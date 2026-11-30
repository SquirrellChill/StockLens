"""Stock batches: one row per delivery of a product, each with its own quantity and expiration date.

Invariant: products.quantity == SUM(stock_batches.quantity_remaining) for that product.
Everything that changes a batch goes through this module, which re-checks the invariant (`recount_product`).
Functions that write must run inside `with db.transaction():`.
"""
import uuid
from datetime import date, datetime
from typing import Iterable, Optional

from .config import settings
from .expiry import EXPIRED, NO_EXPIRATION, SEVERITY, classify, effective_alert_days

# First Expired, First Out. Batches with no expiration date are used last; ties go to the older delivery.
FEFO_ORDER = "expiration_date ASC NULLS LAST, received_at ASC, seq ASC"


class InsufficientStock(Exception):
    def __init__(self, sellable: int, expired: int):
        self.sellable, self.expired = sellable, expired


# ---------------------------------------------------------------- pure logic

def allocate_fefo(batches: Iterable[dict], quantity: int, today: date, allow_expired: bool = False) -> list:
    """Picks which batches to take `quantity` units from, earliest expiry first.

    `batches` must already be in FEFO order. Returns [(batch, units_taken), ...].
    Expired batches are skipped unless `allow_expired`. Raises InsufficientStock otherwise.
    """
    batches = [b for b in batches if b["quantity_remaining"] > 0]
    usable = [b for b in batches if allow_expired or not _is_expired(b, today)]
    sellable = sum(b["quantity_remaining"] for b in usable)
    if quantity > sellable:
        raise InsufficientStock(sellable, sum(b["quantity_remaining"] for b in batches) - sellable)
    plan, left = [], quantity
    for b in usable:
        if left <= 0:
            break
        take = min(left, b["quantity_remaining"])
        plan.append((b, take))
        left -= take
    return plan


def _is_expired(b: dict, today: date) -> bool:
    return b["expiration_date"] is not None and b["expiration_date"] < today


def batch_json(b: dict, alert_days: int, today: date, product_name: Optional[str] = None) -> dict:
    status, days_left = classify(b["expiration_date"], alert_days, today)
    out = {
        "id": b["id"],
        "product_id": b["product_id"],
        "batch_code": b["batch_code"] or "",
        "quantity_received": b["quantity_received"],
        "quantity_remaining": b["quantity_remaining"],
        "unit_cost": float(b["unit_cost"]) if b["unit_cost"] is not None else None,
        "expiration_date": b["expiration_date"].isoformat() if b["expiration_date"] else "",
        "received_at": b["received_at"].isoformat() if isinstance(b["received_at"], datetime) else b["received_at"],
        "source": b["source"],
        "notes": b["notes"] or "",
        "status": status,
        "days_left": days_left,
        "alert_days": alert_days,
    }
    if product_name is not None:
        out["product_name"] = product_name
    return out


def rollup(product: dict, batches: list, today: date) -> dict:
    """Product-level expiration fields, worked out from its batches that still hold stock."""
    alert = effective_alert_days(product["expiration_alert_days"])
    items = [batch_json(b, alert, today) for b in batches]
    live = [b for b in items if b["quantity_remaining"] > 0]
    dated = [b for b in live if b["expiration_date"]]
    nearest = min(dated, key=lambda b: b["expiration_date"], default=None)  # ISO dates sort correctly
    status = max((b["status"] for b in live), key=SEVERITY.get) if live else None
    qty_in = lambda st: sum(b["quantity_remaining"] for b in live if b["status"] == st)  # noqa: E731
    expired_qty = qty_in(EXPIRED)
    return {
        "expiration_alert_days": product["expiration_alert_days"],  # null = "use the system default"
        "effective_alert_days": alert,
        "expiration_status": status,          # worst status among batches in stock; null when out of stock
        "expiration_date": nearest["expiration_date"] if nearest else "",   # the batch that expires first
        "days_left": nearest["days_left"] if nearest else None,
        "expired_quantity": expired_qty,
        "expiring_soon_quantity": qty_in("expiring_soon"),
        "available_quantity": product["quantity"] - (0 if settings.allow_sale_of_expired_stock else expired_qty),
        "batches": items,
    }


# ---------------------------------------------------------------- database

def load_batches(db, user_id: str, product_ids: Optional[list] = None) -> dict:
    """product_id -> its batches in FEFO order (empty batches last)."""
    sql = "SELECT * FROM stock_batches WHERE user_id = %s"
    args: list = [user_id]
    if product_ids is not None:
        sql += " AND product_id = ANY(%s)"
        args.append(product_ids)
    sql += f" ORDER BY (quantity_remaining = 0), {FEFO_ORDER}"
    out: dict = {}
    for b in db.execute(sql, args):
        out.setdefault(b["product_id"], []).append(b)
    return out


def recount_product(db, product_id: str) -> int:
    """Re-derives products.quantity from its batches."""
    row = db.execute(
        "UPDATE products SET quantity = COALESCE((SELECT SUM(quantity_remaining) FROM stock_batches WHERE product_id = products.id), 0) "
        "WHERE id = %s RETURNING quantity",
        (product_id,),
    ).fetchone()
    return row["quantity"]


def add_batch(
    db, user_id: str, product_id: str, quantity: int, expiration_date: Optional[date] = None,
    batch_code: Optional[str] = None, unit_cost: Optional[float] = None, source: str = "manual",
    invoice_id: Optional[str] = None, notes: Optional[str] = None,
) -> dict:
    """Records a new delivery as its own batch and adds it to the product's total stock."""
    db.execute("SELECT id FROM products WHERE id = %s AND user_id = %s FOR UPDATE", (product_id, user_id))
    code = (batch_code or "").strip()[:60]
    if not code:
        n = db.execute("SELECT COUNT(*) AS c FROM stock_batches WHERE product_id = %s", (product_id,)).fetchone()["c"]
        code = f"{datetime.now():%Y%m%d}-{n + 1:02d}"
    row = db.execute(
        "INSERT INTO stock_batches (id, user_id, product_id, batch_code, quantity_received, quantity_remaining, unit_cost, "
        "expiration_date, source, invoice_id, notes) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *",
        (str(uuid.uuid4()), user_id, product_id, code, quantity, quantity, unit_cost, expiration_date, source, invoice_id,
         (notes or "").strip()[:500] or None),
    ).fetchone()
    recount_product(db, product_id)
    return row
