"""Invoice line matching: Matched / Suggested / New.   (single file, read-only)

For every extracted invoice line, compare its name with the shop's active
products and aliases:

    Matched    same name as exactly one product (or one alias), ignoring capitals,
               spacing, punctuation and Khmer digit style  -> returns the product id
    Suggested  not identical but similar (score >= MIN_SCORE, default 0.6)
               -> returns the closest product (+ up to 3 alternatives) to confirm
    New        nothing similar -> "New product"

Endpoints (nothing is ever saved, stock is never touched):
    POST /invoices/match            body: {"items": [{"raw_name": "...", "quantity": 1, "unit_price": 1.5}, ...]}
    GET  /invoices/{id}/match       matches the lines of an uploaded invoice

How to use it in your project:
    1. Put this file at app/routers/invoice_matching.py
    2. In app/main.py:
           from app.routers import invoice_matching
           app.include_router(invoice_matching.router)
    3. It needs ONE thing from your project: `ShopDep` (app/core/security.py), a FastAPI
       dependency that returns an object with `.db` (a Supabase client acting as the
       user), `.shop_id`, and which rejects users who are not members of the shop.
       Optional env vars: PRODUCT_SUGGEST_MIN_SCORE (default 0.6), MAX_MATCH_LINES (default 200).
    Tables read: products(id, name, shop_id, is_active), product_aliases(product_id, alias, shop_id),
                 invoices(id, shop_id), invoice_items(id, invoice_id, shop_id, raw_name, quantity, unit_price).
"""
import os
import re
import unicodedata
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from app.core.security import ShopContext, ShopDep


def _default_min_score() -> float:
    return float(os.getenv("PRODUCT_SUGGEST_MIN_SCORE", "0.6"))


def _max_lines() -> int:
    return int(os.getenv("MAX_MATCH_LINES", "200"))


# ==========================================================================
# 1. THE RULE
# ==========================================================================
MATCHED, SUGGESTED, NEW = "Matched", "Suggested", "New"

_KHMER_DIGITS = str.maketrans("០១២៣៤៥៦៧៨៩", "0123456789")
_INVISIBLE = dict.fromkeys(map(ord, "​‌‍⁠﻿"), None)
# Keep letters/digits (any script) and the Khmer letters, vowel signs and coeng
# (\w alone would cut Khmer words at every vowel sign). Everything else is a separator.
_SEPARATORS = re.compile(r"[^\wក-៓ៗៜ៝]+")
MAX_ALTERNATIVES = 3


# --------------------------------------------------------------------------
# data
# --------------------------------------------------------------------------
@dataclass(frozen=True)
class Candidate:
    """One name a product can be recognised by (its name, or one alias)."""

    product_id: str
    product_name: str
    text: str  # the name or alias as written
    source: str  # "name" | "alias"
    norm: str = ""
    compact: str = ""

    @staticmethod
    def build(product_id: str, product_name: str, text: str, source: str) -> "Candidate":
        n = normalize(text)
        return Candidate(product_id, product_name, text, source, n, n.replace(" ", ""))


@dataclass
class LineResult:
    status: str
    product_id: str | None = None  # set only for Matched (a confirmed link)
    suggested_product_id: str | None = None  # set only for Suggested (needs the owner's OK)
    product_name: str | None = None
    score: float = 0.0
    matched_on: str | None = None  # "name" | "alias" (Matched) or the closest text (Suggested)
    alternatives: list[dict] = field(default_factory=list)
    message: str = ""


# --------------------------------------------------------------------------
# text normalisation + similarity
# --------------------------------------------------------------------------
def normalize(text: str) -> str:
    """'  Coca-COLA  Can 330ML. ' -> 'coca cola can 330ml'. Khmer digits become 0-9."""
    text = unicodedata.normalize("NFKC", text or "").translate(_INVISIBLE).translate(_KHMER_DIGITS)
    text = text.replace("_", " ").casefold()
    return " ".join(_SEPARATORS.sub(" ", text).split())


def similarity(a: str, b: str) -> float:
    """0-1 score between two normalised strings.

    Character similarity catches typos and OCR slips ("Coca-Colla"); a token
    rule catches a short name inside a longer one ("coke" in "coke zero 330ml").
    """
    if not a or not b:
        return 0.0
    score = SequenceMatcher(None, a, b, autojunk=False).ratio()
    ta, tb = set(a.split()), set(b.split())
    if ta and tb and (ta <= tb or tb <= ta):
        score = max(score, 0.6 + 0.3 * min(len(ta), len(tb)) / max(len(ta), len(tb)))
    return round(min(score, 0.99), 4)  # 1.0 is reserved for an exact match


# --------------------------------------------------------------------------
# the rule (pure: no database)
# --------------------------------------------------------------------------
def classify(raw_name: str, candidates: list[Candidate], min_score: float | None = None) -> LineResult:
    min_score = _default_min_score() if min_score is None else min_score
    norm = normalize(raw_name)
    compact = norm.replace(" ", "")
    if not compact:
        return LineResult(NEW, message="New product: the line has no readable name")

    # 1) exact name (formatting differences ignored)
    exact = [c for c in candidates if c.compact == compact]
    if exact:
        by_name = {c.product_id: c for c in exact if c.source == "name"}
        hits = by_name or {c.product_id: c for c in exact}  # a real product name beats an alias
        if len(hits) == 1:
            hit = next(iter(hits.values()))
            return LineResult(
                MATCHED,
                product_id=hit.product_id,
                product_name=hit.product_name,
                score=1.0,
                matched_on=hit.source,
                message=f"Exact {hit.source} match",
            )
        ranked = sorted(hits.values(), key=lambda c: c.product_name.casefold())
        return LineResult(
            SUGGESTED,
            suggested_product_id=ranked[0].product_id,
            product_name=ranked[0].product_name,
            score=1.0,
            matched_on=ranked[0].source,
            alternatives=[_alt(c, 1.0) for c in ranked[1 : 1 + MAX_ALTERNATIVES]],
            message="Several products share this name: choose one",
        )

    # 2) similar name: best score per product over its name and aliases
    best: dict[str, tuple[float, Candidate]] = {}
    for c in candidates:
        s = similarity(norm, c.norm)
        if s > best.get(c.product_id, (0.0, c))[0]:
            best[c.product_id] = (s, c)
    ranked_scores = sorted(best.values(), key=lambda t: (-t[0], t[1].product_name.casefold()))
    ranked_scores = [t for t in ranked_scores if t[0] >= min_score]
    if ranked_scores:
        top_score, top = ranked_scores[0]
        return LineResult(
            SUGGESTED,
            suggested_product_id=top.product_id,
            product_name=top.product_name,
            score=top_score,
            matched_on=top.text,
            alternatives=[_alt(c, s) for s, c in ranked_scores[1 : 1 + MAX_ALTERNATIVES]],
            message="Similar to an existing product: please confirm",
        )

    return LineResult(NEW, message="New product: nothing similar in this shop")


def _alt(c: Candidate, score: float) -> dict:
    return {"product_id": c.product_id, "product_name": c.product_name, "score": round(score, 4)}


# --------------------------------------------------------------------------
# database access (read-only)
# --------------------------------------------------------------------------
PAGE = 1000  # PostgREST returns at most 1000 rows per request


def _fetch_all(make_query) -> list[dict]:
    rows: list[dict] = []
    offset = 0
    while True:
        page = make_query().range(offset, offset + PAGE - 1).execute().data or []
        rows.extend(page)
        if len(page) < PAGE:
            return rows
        offset += PAGE


def load_candidates(shop: ShopContext) -> list[Candidate]:
    """Every active product name and alias of the shop. Read once per request,
    so matching a whole invoice costs two queries, not two per line."""
    products = _fetch_all(
        lambda: shop.db.table("products")
        .select("id, name")
        .eq("shop_id", shop.shop_id)
        .eq("is_active", True)
        .order("name")
    )
    names = {p["id"]: p["name"] for p in products}
    aliases = _fetch_all(
        lambda: shop.db.table("product_aliases")
        .select("product_id, alias")
        .eq("shop_id", shop.shop_id)
        .order("alias")
    )
    candidates = [Candidate.build(pid, name, name, "name") for pid, name in names.items()]
    candidates += [
        Candidate.build(a["product_id"], names[a["product_id"]], a["alias"], "alias")
        for a in aliases
        if a["product_id"] in names  # skip aliases of deleted (inactive) products
    ]
    return candidates


def match_lines(shop: ShopContext, raw_names: list[str]) -> list[LineResult]:
    """Apply the rule to every line of an invoice. Read-only."""
    candidates = load_candidates(shop)
    return [classify(name, candidates) for name in raw_names]


# ==========================================================================
# 2. REQUEST / RESPONSE MODELS
# ==========================================================================
LineStatus = Literal["Matched", "Suggested", "New"]


class LineIn(BaseModel):
    raw_name: str = Field(min_length=1, max_length=300, description="Product name as read from the invoice")
    quantity: float | None = Field(default=None, description="Optional: echoed back so the UI can keep the row together")
    unit_price: float | None = None

    model_config = {"json_schema_extra": {"examples": [{"raw_name": "Coca-Cola Can 330ml", "quantity": 24, "unit_price": 0.6}]}}


class MatchRequest(BaseModel):
    items: list[LineIn] = Field(min_length=1, description="The extracted invoice lines (max 200)")


class Alternative(BaseModel):
    product_id: UUID
    product_name: str
    score: float


class Suggestion(BaseModel):
    product_id: UUID
    product_name: str
    score: float = Field(description="0-1 similarity; 1.0 only when several products share the exact name")


class LineMatch(BaseModel):
    index: int = Field(description="Position of the line in the request / invoice (0-based)")
    item_id: UUID | None = Field(default=None, description="invoice_items.id when matching a stored invoice")
    raw_name: str
    quantity: float | None = None
    unit_price: float | None = None
    status: LineStatus
    product_id: UUID | None = Field(default=None, description="Set only when status is Matched")
    product_name: str | None = None
    suggestion: Suggestion | None = Field(default=None, description="Set only when status is Suggested: the closest product")
    matched_on: str | None = Field(default=None, description="Matched: 'name' or 'alias'. Suggested: the text it resembles")
    alternatives: list[Alternative] = []
    message: str


class MatchSummary(BaseModel):
    total: int
    matched: int
    suggested: int
    new: int


class MatchResponse(BaseModel):
    invoice_id: UUID | None = None
    summary: MatchSummary
    items: list[LineMatch]
    saved: Literal[False] = Field(default=False, description="Always false: matching never changes the database or the stock")


# ==========================================================================
# 3. ENDPOINTS
# ==========================================================================
router = APIRouter(prefix="/invoices", tags=["Invoices: product matching"])


def _build_response(lines: list[dict], results: list[LineResult], invoice_id: str | None = None) -> MatchResponse:
    items = []
    for i, (line, r) in enumerate(zip(lines, results)):
        items.append(
            LineMatch(
                index=i,
                item_id=line.get("item_id"),
                raw_name=line["raw_name"],
                quantity=line.get("quantity"),
                unit_price=line.get("unit_price"),
                status=r.status,
                product_id=r.product_id,
                product_name=r.product_name,
                suggestion=(
                    Suggestion(product_id=r.suggested_product_id, product_name=r.product_name, score=r.score)
                    if r.status == SUGGESTED
                    else None
                ),
                matched_on=r.matched_on,
                alternatives=r.alternatives,
                message=r.message,
            )
        )
    count = lambda s: sum(1 for r in results if r.status == s)  # noqa: E731
    return MatchResponse(
        invoice_id=invoice_id,
        summary=MatchSummary(total=len(results), matched=count(MATCHED), suggested=count(SUGGESTED), new=count(NEW)),
        items=items,
    )


@router.post("/match", response_model=MatchResponse)
def match_extracted_lines(body: MatchRequest, shop: ShopDep):
    """Check every extracted invoice line against the shop's products.

    Each line comes back as **Matched** (exact name, with the product id),
    **Suggested** (similar: the closest product) or **New** (no match).

    Read-only: nothing is saved and no stock changes. Send the lines exactly as
    the review screen shows them, so the owner can match before confirming."""
    limit = _max_lines()
    if len(body.items) > limit:
        raise HTTPException(422, f"At most {limit} lines per request")
    lines = [i.model_dump() for i in body.items]
    return _build_response(lines, match_lines(shop, [l["raw_name"] for l in lines]))


@router.get("/{invoice_id}/match", response_model=MatchResponse)
def match_stored_invoice(invoice_id: UUID, shop: ShopDep):
    """Same check for an invoice that was already uploaded and extracted.
    Reads its lines; changes nothing (the lines keep whatever product they have)."""
    invoice = (
        shop.db.table("invoices").select("id").eq("id", str(invoice_id)).eq("shop_id", shop.shop_id).limit(1).execute().data
    )
    if not invoice:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Invoice not found")
    rows = (
        shop.db.table("invoice_items")
        .select("id, raw_name, quantity, unit_price")
        .eq("invoice_id", str(invoice_id))
        .eq("shop_id", shop.shop_id)
        .order("raw_name")
        .execute()
        .data
    )
    lines = [
        {"item_id": r["id"], "raw_name": r["raw_name"], "quantity": r["quantity"], "unit_price": r["unit_price"]} for r in rows
    ]
    return _build_response(lines, match_lines(shop, [l["raw_name"] for l in lines]), str(invoice_id))
