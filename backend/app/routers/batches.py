"""Stock batches: list them (with expiration status), correct one, or write one off."""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel

from ..config import settings
from ..db import get_db
from ..expiry import EXPIRED, EXPIRING_SOON, STATUSES, effective_alert_days
from ..security import current_user
from ..stock_batches import batch_json, load_batches, recount_product
from .products import parse_alert_days, parse_expiry, respond, today_of, whole_quantity  # noqa: F401

router = APIRouter(prefix="/api/batches", tags=["batches"])


class BatchUpdate(BaseModel):
    """Only the fields that are sent are changed. expiration_date "" clears the date."""
    batch_code: Optional[str] = None
    expiration_date: Optional[str] = None
    quantity_remaining: Optional[int] = None   # a stock-count correction; the product total follows
    notes: Optional[str] = None


def list_batches(db, user_id: str, today: date, status: Optional[str] = None, product_id: Optional[str] = None,
                 include_empty: bool = False) -> list:
    """Every batch with its status, soonest expiry first (undated last). Empty batches are hidden by default."""
    sql = "SELECT id, name, expiration_alert_days, image FROM products WHERE user_id = %s"
    args: list = [user_id]
    if product_id:
        sql += " AND id = %s"
        args.append(product_id)
    products = {p["id"]: p for p in db.execute(sql, args)}
    out = []
    for pid, rows in load_batches(db, user_id, list(products)).items():
        p = products[pid]
        alert = effective_alert_days(p["expiration_alert_days"])
        for b in rows:
            if b["quantity_remaining"] <= 0 and not include_empty:
                continue
            item = batch_json(b, alert, today, product_name=p["name"])
            item["image_url"] = p["image"]
            if status is None or item["status"] == status:
                out.append(item)
    out.sort(key=lambda b: (b["quantity_remaining"] == 0, b["expiration_date"] == "", b["expiration_date"], b["product_name"].lower()))
    return out


@router.get("/config")
def config(_user=Depends(current_user)):
    return {
        "default_alert_days": settings.expiration_alert_default_days,
        "allow_sale_of_expired_stock": settings.allow_sale_of_expired_stock,
    }


@router.get("")
def get_batches(
    status: Optional[str] = Query(default=None, description="expired | expiring_soon | safe | no_expiration"),
    product_id: Optional[str] = None,
    include_empty: bool = False,
    today=Depends(today_of), user=Depends(current_user), db=Depends(get_db),
):
    if status is not None and status not in STATUSES:
        raise HTTPException(400, f"status must be one of: {', '.join(STATUSES)}.")
    return list_batches(db, user["id"], today, status, product_id, include_empty)


def _owned_batch(db, user, batch_id: str):
    row = db.execute("SELECT * FROM stock_batches WHERE id = %s AND user_id = %s", (batch_id, user["id"])).fetchone()
    if not row:
        raise HTTPException(404, "Batch not found.")
    return row


@router.put("/{batch_id}")
def update_batch(batch_id: str, body: BatchUpdate, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    """Returns the whole product (with its batches), because correcting a batch changes the product's totals."""
    sent = body.model_fields_set
    with db.transaction():
        batch = _owned_batch(db, user, batch_id)
        # Lock the product first (same order as sales) so a correction can't interleave with a sale.
        db.execute("SELECT id FROM products WHERE id = %s FOR UPDATE", (batch["product_id"],))
        batch = _owned_batch(db, user, batch_id)
        changes: dict = {}
        if "batch_code" in sent:
            changes["batch_code"] = (body.batch_code or "").strip()[:60] or None
        if "expiration_date" in sent:
            changes["expiration_date"] = parse_expiry(body.expiration_date)
        if "notes" in sent:
            changes["notes"] = (body.notes or "").strip()[:500] or None
        if "quantity_remaining" in sent:
            q = whole_quantity(body.quantity_remaining if body.quantity_remaining is not None else -1)
            changes["quantity_remaining"] = q
            changes["quantity_received"] = max(batch["quantity_received"], q)  # never "received less than we hold"
        if changes:
            sets = ", ".join(f"{k} = %s" for k in changes)
            db.execute(f"UPDATE stock_batches SET {sets} WHERE id = %s", (*changes.values(), batch_id))
            recount_product(db, batch["product_id"])
    return respond(db, user, batch["product_id"], today)


@router.delete("/{batch_id}")
def write_off_batch(batch_id: str, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    """Removes a batch (e.g. expired goods thrown away) and takes its remaining units off the product's stock."""
    with db.transaction():
        batch = _owned_batch(db, user, batch_id)
        db.execute("SELECT id FROM products WHERE id = %s FOR UPDATE", (batch["product_id"],))
        db.execute("DELETE FROM stock_batches WHERE id = %s", (batch_id,))
        recount_product(db, batch["product_id"])
    return respond(db, user, batch["product_id"], today)
