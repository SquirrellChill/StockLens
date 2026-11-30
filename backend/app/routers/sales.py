import uuid
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from ..config import settings
from ..db import get_db
from ..security import current_user
from ..stock_batches import FEFO_ORDER, InsufficientStock, allocate_fefo, recount_product
from .products import today_of

router = APIRouter(prefix="/api/sales", tags=["sales"])


class SaleItemIn(BaseModel):
    product_id: str
    quantity: int
    # name / unit_price may be sent by the client but are ignored: the server uses current product data.
    name: Optional[str] = None
    unit_price: Optional[float] = None


class SaleIn(BaseModel):
    items: List[SaleItemIn]


def serialize(sale, items, taken=None) -> dict:
    """`taken`: sale_item id -> the batches that line was drawn from."""
    taken = taken or {}
    return {
        "id": sale["id"],
        "date": sale["date"].isoformat(),
        "total": float(sale["total"]),
        "items": [
            {
                "product_id": i["product_id"], "name": i["name"], "quantity": i["quantity"], "unit_price": float(i["unit_price"]),
                "batches": [
                    {"batch_code": t["batch_code"] or "", "expiration_date": t["expiration_date"].isoformat() if t["expiration_date"] else "", "quantity": t["quantity"]}
                    for t in taken.get(i["id"], [])
                ],
            }
            for i in items
        ],
    }


def _taken_by_item(db, item_ids: list) -> dict:
    out: dict = {}
    if item_ids:
        for t in db.execute("SELECT * FROM sale_item_batches WHERE sale_item_id = ANY(%s) ORDER BY id", (item_ids,)):
            out.setdefault(t["sale_item_id"], []).append(t)
    return out


@router.post("", status_code=201)
def confirm_sale(body: SaleIn, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    """Records a sale. Each line is taken from the product's batches FEFO (earliest expiry first)."""
    if not body.items:
        raise HTTPException(400, "Add at least one item before confirming.")
    wanted: dict[str, int] = {}
    for item in body.items:
        if item.quantity < 1:
            raise HTTPException(400, "Every item needs a quantity of at least 1.")
        wanted[item.product_id] = wanted.get(item.product_id, 0) + item.quantity

    with db.transaction():
        # Lock the rows (in a fixed order, so two sales can't deadlock) before checking stock.
        products = {
            p["id"]: p
            for p in db.execute(
                "SELECT * FROM products WHERE user_id = %s AND id = ANY(%s) ORDER BY id FOR UPDATE",
                (user["id"], list(wanted)),
            )
        }
        if len(products) != len(wanted):
            raise HTTPException(404, "One of these products no longer exists in your inventory.")
        by_product: dict[str, list] = {}
        for b in db.execute(
            f"SELECT * FROM stock_batches WHERE product_id = ANY(%s) AND quantity_remaining > 0 ORDER BY product_id, {FEFO_ORDER} FOR UPDATE",
            (list(wanted),),
        ):
            by_product.setdefault(b["product_id"], []).append(b)

        plans = {}
        for pid, qty in wanted.items():
            p = products[pid]
            try:
                plans[pid] = allocate_fefo(by_product.get(pid, []), qty, today, settings.allow_sale_of_expired_stock)
            except InsufficientStock as e:
                if e.expired and qty <= e.sellable + e.expired:
                    raise HTTPException(409, (
                        f"Only {e.sellable} unexpired “{p['name']}” can be sold. {e.expired} more are expired: "
                        "write them off on the Expiration page, or sell fewer."))
                raise HTTPException(409, f"Not enough stock for “{p['name']}” (only {e.sellable} left).")

        total = round(sum(qty * float(products[pid]["unit_price"]) for pid, qty in wanted.items()), 2)
        sale = db.execute(
            "INSERT INTO sales (id, user_id, total) VALUES (%s,%s,%s) RETURNING *", (str(uuid.uuid4()), user["id"], total)
        ).fetchone()
        for pid, qty in wanted.items():
            p = products[pid]
            line = db.execute(
                "INSERT INTO sale_items (sale_id, product_id, name, quantity, unit_price) VALUES (%s,%s,%s,%s,%s) RETURNING id",
                (sale["id"], pid, p["name"], qty, p["unit_price"]),
            ).fetchone()
            for batch, take in plans[pid]:
                db.execute("UPDATE stock_batches SET quantity_remaining = quantity_remaining - %s WHERE id = %s", (take, batch["id"]))
                db.execute(
                    "INSERT INTO sale_item_batches (sale_item_id, batch_id, batch_code, expiration_date, quantity) VALUES (%s,%s,%s,%s,%s)",
                    (line["id"], batch["id"], batch["batch_code"], batch["expiration_date"], take),
                )
            recount_product(db, pid)  # products.quantity = sum of its batches, always
    items = db.execute("SELECT * FROM sale_items WHERE sale_id = %s ORDER BY id", (sale["id"],)).fetchall()
    return serialize(sale, items, _taken_by_item(db, [i["id"] for i in items]))


@router.get("")
def list_sales(user=Depends(current_user), db=Depends(get_db)):
    sales = db.execute("SELECT * FROM sales WHERE user_id = %s ORDER BY date DESC, seq DESC", (user["id"],)).fetchall()
    by_sale: dict[str, list] = {s["id"]: [] for s in sales}
    all_items: list = []
    if by_sale:
        for i in db.execute("SELECT * FROM sale_items WHERE sale_id = ANY(%s) ORDER BY id", (list(by_sale),)):
            by_sale[i["sale_id"]].append(i)
            all_items.append(i["id"])
    taken = _taken_by_item(db, all_items)
    return [serialize(s, by_sale[s["id"]], taken) for s in sales]
