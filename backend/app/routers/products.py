import base64
import io
import uuid
from datetime import date
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from psycopg.types.json import Jsonb
from pydantic import BaseModel

from ..config import settings
from ..db import get_db
from ..expiry import local_today
from ..invoice_stock import find_product_by_name, lock_products
from ..security import current_user
from ..stock_batches import add_batch, load_batches, rollup

router = APIRouter(prefix="/api/products", tags=["products"])


class ProductIn(BaseModel):
    """Create a product. `quantity` + `expiration_date` become its first stock batch."""
    name: str
    quantity: float
    unit_price: float
    expiration_date: Optional[str] = ""
    alternative_names: Optional[List[str]] = None
    expiration_alert_days: Optional[int] = None   # null/absent = use the system default
    batch_code: Optional[str] = None


class ProductUpdate(BaseModel):
    """Edit a product's details. Stock and expiry are not edited here: they belong to batches
    (POST /api/products/{id}/batches to restock, PUT /api/batches/{id} to correct one)."""
    name: str
    unit_price: float
    alternative_names: Optional[List[str]] = None
    expiration_alert_days: Optional[int] = None


class RestockIn(BaseModel):
    quantity: float
    expiration_date: Optional[str] = ""
    batch_code: Optional[str] = None
    unit_price: Optional[float] = None      # the new purchase/selling price, if it changed
    notes: Optional[str] = None


def today_of(tz_offset: int = Query(default=0, ge=-840, le=840)):
    """The shop's calendar date; the browser sends its getTimezoneOffset() as ?tz_offset=."""
    return local_today(tz_offset)


def parse_expiry(value: Optional[str]) -> Optional[date]:
    exp = (value or "").strip()
    if not exp:
        return None
    try:
        return date.fromisoformat(exp)
    except ValueError:
        raise HTTPException(400, "Expiration date must look like YYYY-MM-DD.")


def parse_alert_days(value: Optional[int]) -> Optional[int]:
    if value is None:
        return None
    if not 0 <= value <= 3650:
        raise HTTPException(400, "Expiration alert days must be between 0 and 3650.")
    return value


def whole_quantity(value: float, minimum: int = 0) -> int:
    if not float(value).is_integer():
        raise HTTPException(400, "Quantity must be a whole number.")
    if value < minimum:
        raise HTTPException(400, "Please enter a valid non-negative number." if minimum == 0 else f"Quantity must be at least {minimum}.")
    if value > 10_000_000:
        raise HTTPException(400, "That number is too large.")
    return int(value)


def serialize(row, batches, today: date) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "quantity": row["quantity"],            # total across all batches
        "unit_price": float(row["unit_price"]),
        "alternative_names": row["alternative_names"] or [],
        "image_url": row.get("image"),
        **rollup(row, batches, today),
    }


def respond(db, user, product_id: str, today: date) -> dict:
    """The product as the API returns it everywhere: fresh row plus its batches."""
    row = _get_owned(db, user, product_id)
    return serialize(row, load_batches(db, user["id"], [product_id]).get(product_id, []), today)


def clean_common(name: str, unit_price: float, alternative_names) -> dict:
    name = name.strip()
    if not name:
        raise HTTPException(400, "Please complete all required fields.")
    if len(name) > 200:
        raise HTTPException(400, "Product name is too long.")
    if unit_price < 0:
        raise HTTPException(400, "Please enter a valid non-negative number.")
    if unit_price > 100_000_000:
        raise HTTPException(400, "That number is too large.")
    alts, seen = [], set()
    for n in alternative_names or []:
        n = str(n).strip()
        if n and n.lower() not in seen and len(n) <= 200:
            seen.add(n.lower())
            alts.append(n)
    return {"name": name, "unit_price": round(float(unit_price), 4), "alternative_names": Jsonb(alts)}


def _get_owned(db, user, product_id: str):
    row = db.execute("SELECT * FROM products WHERE id = %s AND user_id = %s", (product_id, user["id"])).fetchone()
    if not row:
        raise HTTPException(404, "Product not found.")
    return row


@router.get("")
def list_products(today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    rows = db.execute("SELECT * FROM products WHERE user_id = %s ORDER BY created_at DESC, seq DESC", (user["id"],)).fetchall()
    batches = load_batches(db, user["id"])
    return [serialize(r, batches.get(r["id"], []), today) for r in rows]


@router.get("/{product_id}")
def get_product(product_id: str, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    return respond(db, user, product_id, today)


@router.post("", status_code=201)
def create_product(body: ProductIn, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    d = clean_common(body.name, body.unit_price, body.alternative_names)
    qty = whole_quantity(body.quantity)
    expiry = parse_expiry(body.expiration_date)
    alert = parse_alert_days(body.expiration_alert_days)
    with db.transaction():
        lock_products(db, user["id"])
        names = [d["name"], *d["alternative_names"].obj]
        for n in names:
            if find_product_by_name(db, user["id"], n):
                raise HTTPException(409, f"You already have a product called “{n}”. Restock that one instead of adding it again.")
        pid = str(uuid.uuid4())
        db.execute(
            "INSERT INTO products (id, user_id, name, quantity, unit_price, alternative_names, expiration_alert_days) "
            "VALUES (%s,%s,%s,0,%s,%s,%s)",
            (pid, user["id"], d["name"], d["unit_price"], d["alternative_names"], alert),
        )
        if qty > 0:
            add_batch(db, user["id"], pid, qty, expiry, body.batch_code, d["unit_price"])
    return respond(db, user, pid, today)


@router.post("/{product_id}/batches", status_code=201)
def restock_product(product_id: str, body: RestockIn, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    """Restock: the existing product is updated and the delivery is tracked as its own batch."""
    qty = whole_quantity(body.quantity, minimum=1)
    expiry = parse_expiry(body.expiration_date)
    if body.unit_price is not None and not 0 <= body.unit_price <= 100_000_000:
        raise HTTPException(400, "Please enter a valid non-negative number.")
    with db.transaction():
        _get_owned(db, user, product_id)
        add_batch(db, user["id"], product_id, qty, expiry, body.batch_code, body.unit_price, notes=body.notes)
        if body.unit_price is not None:
            db.execute("UPDATE products SET unit_price = %s WHERE id = %s", (round(float(body.unit_price), 4), product_id))
    return respond(db, user, product_id, today)


@router.put("/{product_id}")
def update_product(product_id: str, body: ProductUpdate, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    d = clean_common(body.name, body.unit_price, body.alternative_names)
    alert = parse_alert_days(body.expiration_alert_days)
    row = db.execute(
        "UPDATE products SET name=%s, unit_price=%s, alternative_names=%s, expiration_alert_days=%s "
        "WHERE id=%s AND user_id=%s RETURNING id",
        (d["name"], d["unit_price"], d["alternative_names"], alert, product_id, user["id"]),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Product not found.")
    return respond(db, user, product_id, today)


@router.delete("/{product_id}", status_code=204)
def delete_product(product_id: str, user=Depends(current_user), db=Depends(get_db)):
    cur = db.execute("DELETE FROM products WHERE id = %s AND user_id = %s", (product_id, user["id"]))
    if cur.rowcount == 0:
        raise HTTPException(404, "Product not found.")
    return Response(status_code=204)


PRODUCT_IMAGE_SIZE = 320  # px, square; small enough to send the whole product list in one response


@router.post("/{product_id}/image")
def upload_product_image(product_id: str, file: UploadFile = File(...), today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    """Sets (or replaces) the product's photo. The server re-encodes whatever it is sent as a square JPEG,
    so the browser's resizing is a courtesy, not something we rely on."""
    _get_owned(db, user, product_id)
    raw = file.file.read(settings.max_upload_bytes + 1)
    if len(raw) > settings.max_upload_bytes:
        raise HTTPException(413, "That image is too large. Please choose one under 10 MB.")
    try:
        img = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
        raise HTTPException(400, "We could not read that image. Try a JPG, PNG or WebP photo.")
    img = ImageOps.fit(img, (PRODUCT_IMAGE_SIZE, PRODUCT_IMAGE_SIZE))
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=82)
    data_url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    db.execute("UPDATE products SET image = %s WHERE id = %s AND user_id = %s", (data_url, product_id, user["id"]))
    return respond(db, user, product_id, today)


@router.delete("/{product_id}/image")
def remove_product_image(product_id: str, today=Depends(today_of), user=Depends(current_user), db=Depends(get_db)):
    _get_owned(db, user, product_id)
    db.execute("UPDATE products SET image = NULL WHERE id = %s AND user_id = %s", (product_id, user["id"]))
    return respond(db, user, product_id, today)