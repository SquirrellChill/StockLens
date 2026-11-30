"""Turns confirmed invoice lines into stock.

For every line of an invoice:
  * if the shop already has a product with that name (or one of its alternative names),
    the line's quantity is added to that product's stock;
  * otherwise a NEW product is created with the line's name and price, and the line's
    quantity as its starting stock;
  * either way the saved invoice line is linked to the product (invoice_items.product_id).

Call `apply_invoice_lines` inside the same transaction that inserts the invoice, so the
invoice, its lines, the new products and the stock changes all succeed or fail together.
"""
import re
import unicodedata
import uuid
from typing import Iterable

_KHMER_DIGITS = str.maketrans("០១២៣៤៥៦៧៨៩", "0123456789")
_INVISIBLE = dict.fromkeys(map(ord, "\u200b\u200c\u200d\u2060\ufeff"), None)
# Letters/digits of any script plus Khmer letters, vowel signs and coeng; everything else is a separator.
_SEPARATORS = re.compile(r"[^\wក-៓ៗៜ៝]+")


def name_key(text: str) -> str:
    """The identity of a product name: 'Coca-Cola ', 'coca cola' and 'COCA–COLA' share one key.

    Ignores capitals, spacing, punctuation and Khmer digit style (the same rule the
    invoice matcher uses for an exact match). A name with no letters or digits at all
    (e.g. '---') keeps its own text as key so it is never merged with another such name.
    """
    text = unicodedata.normalize("NFKC", text or "").translate(_INVISIBLE).translate(_KHMER_DIGITS)
    text = text.replace("_", " ").casefold()
    compact = "".join(_SEPARATORS.sub(" ", text).split())
    return compact or text.strip()


def _product_index(db, user_id: str) -> dict[str, str]:
    """name_key -> product id for this shop. Real names win over alternative names, and the
    oldest product wins when the shop already holds duplicates, so the choice is stable."""
    rows = db.execute(
        "SELECT id, name, alternative_names FROM products WHERE user_id = %s ORDER BY created_at, seq",
        (user_id,),
    ).fetchall()
    index: dict[str, str] = {}
    for p in rows:
        index.setdefault(name_key(p["name"]), p["id"])
    for p in rows:
        for alt in p["alternative_names"] or []:
            index.setdefault(name_key(alt), p["id"])
    return index


def find_product_by_name(db, user_id: str, name: str):
    """The id of the shop's product that `name` refers to (by name or alternative name), or None.
    Call after taking `lock_products` so the answer can't go stale before you insert."""
    return _product_index(db, user_id).get(name_key(name))


def lock_products(db, user_id: str) -> None:
    """Serialises product creation for one shop until the current transaction ends."""
    db.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (f"products:{user_id}",))


def apply_invoice_lines(db, user_id: str, invoice_id: str, lines: Iterable[dict]) -> None:
    """lines: dicts with name (non-empty), quantity (int > 0) and unit_price (>= 0), already validated.

    Must run inside `with db.transaction():`.
    """
    # Two invoices confirmed at the same moment must not both decide "this product doesn't exist yet".
    # The lock is per shop, held until the transaction ends, so the second one waits and then sees
    # the products the first one created. (A unique index would fail on shops that already hold duplicates.)
    lock_products(db, user_id)
    index = _product_index(db, user_id)

    for line in lines:
        key = name_key(line["name"])
        product_id = index.get(key)
        if product_id:
            db.execute(
                "UPDATE products SET quantity = quantity + %s, "
                "unit_price = CASE WHEN %s > 0 THEN %s ELSE unit_price END WHERE id = %s",
                (line["quantity"], line["unit_price"], line["unit_price"], product_id),
            )
        else:
            product_id = str(uuid.uuid4())
            db.execute(
                "INSERT INTO products (id, user_id, name, quantity, unit_price) VALUES (%s,%s,%s,%s,%s)",
                (product_id, user_id, line["name"], line["quantity"], line["unit_price"]),
            )
            index[key] = product_id  # the same name again on this invoice adds to it, not a second product
        db.execute(
            "INSERT INTO invoice_items (invoice_id, product_id, name, quantity, unit_price) VALUES (%s,%s,%s,%s,%s)",
            (invoice_id, product_id, line["name"], line["quantity"], line["unit_price"]),
        )