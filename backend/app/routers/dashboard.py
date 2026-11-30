from datetime import date as date_type, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query

from ..config import settings
from ..db import get_db
from ..expiry import EXPIRED, EXPIRING_SOON, STATUSES
from ..security import current_user
from .batches import list_batches

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


def _money(value: float) -> str:
    return f"${value:,.2f}"


@router.get("")
def summary(
    # JavaScript's Date.getTimezoneOffset(): minutes *behind* UTC (UTC+7 -> -420). Used to define "today".
    tz_offset: int = Query(default=0, ge=-840, le=840),
    # Optional day picked in the calendar (YYYY-MM-DD). Defaults to the shop's local today.
    date: str | None = Query(default=None),
    user=Depends(current_user),
    db=Depends(get_db),
):
    uid = user["id"]
    shift = timedelta(minutes=-tz_offset)
    local_today = (datetime.now(timezone.utc) + shift).date()

    if date:
        try:
            selected = date_type.fromisoformat(date)
        except ValueError:
            raise HTTPException(status_code=422, detail="date must be YYYY-MM-DD")
    else:
        selected = local_today

    # UTC midnight of the selected day; every window below is wide enough to cover any timezone,
    # then rows are filtered precisely in shop-local time.
    base = datetime(selected.year, selected.month, selected.day, tzinfo=timezone.utc)

    total_products = db.execute("SELECT COUNT(*) AS c FROM products WHERE user_id = %s", (uid,)).fetchone()["c"]
    low = db.execute(
        "SELECT id, name, quantity, image FROM products WHERE user_id = %s AND quantity <= %s ORDER BY quantity ASC, name ASC",
        (uid, settings.low_stock_threshold),
    ).fetchall()

    # Sales for the 7 days ending on the selected day (and the selected day's own total / count).
    per_day: dict = {}
    count_by_day: dict = {}
    for s in db.execute(
        "SELECT date, total FROM sales WHERE user_id = %s AND date >= %s AND date < %s",
        (uid, base - timedelta(days=9), base + timedelta(days=3)),
    ):
        d = (s["date"] + shift).date()
        per_day[d] = per_day.get(d, 0.0) + float(s["total"])
        count_by_day[d] = count_by_day.get(d, 0) + 1
    selected_sales = per_day.get(selected, 0.0)
    selected_orders = count_by_day.get(selected, 0)
    sales_by_day = [
        {"date": d.isoformat(), "label": f"{d:%a}", "total": round(per_day.get(d, 0.0), 2)}
        for d in (selected - timedelta(days=i) for i in range(6, -1, -1))
    ]

    activity = []
    for s in db.execute(
        "SELECT s.date, s.total, (SELECT COUNT(*) FROM sale_items WHERE sale_id = s.id) AS n FROM sales s WHERE user_id = %s ORDER BY date DESC LIMIT 5", (uid,)
    ):
        activity.append((s["date"], f"Sale · {s['n']} item{'' if s['n'] == 1 else 's'}", float(s["total"])))
    for i in db.execute("SELECT date, supplier, total FROM invoices WHERE user_id = %s ORDER BY date DESC LIMIT 5", (uid,)):
        activity.append((i["date"], f"Invoice · {i['supplier']}", float(i["total"])))
    activity.sort(key=lambda a: a[0], reverse=True)

    def label(when: datetime) -> str:
        d = when + shift
        return f"{d:%b} {d.day}, {d.year}"

    # Batches that need attention, judged against each product's own alert window (always relative to real today).
    all_batches = list_batches(db, uid, local_today)
    urgent = [b for b in all_batches if b["status"] in (EXPIRED, EXPIRING_SOON)]
    stock_by_status = {st: 0 for st in STATUSES}
    for b in all_batches:
        stock_by_status[b["status"]] += b["quantity_remaining"]
    urgent.sort(key=lambda b: (b["days_left"], b["product_name"].lower()))

    return {
        "selected_date": selected.isoformat(),
        "is_today": selected == local_today,
        "sales_by_day": sales_by_day,
        "stock_by_status": stock_by_status,
        "expired_batches": sum(1 for b in urgent if b["status"] == EXPIRED),
        "expiring_soon_batches": sum(1 for b in urgent if b["status"] == EXPIRING_SOON),
        "expiring_items": urgent[:8],
        "default_alert_days": settings.expiration_alert_default_days,
        "total_products": total_products,
        "today_sales": round(selected_sales, 2),  # kept for compatibility: total of the SELECTED day
        "selected_orders": selected_orders,
        "low_stock": len(low),
        "low_stock_items": [{"id": r["id"], "name": r["name"], "quantity": r["quantity"], "image_url": r["image"]} for r in low[:5]],
        "recent_activity": [{"date": label(d), "title": t, "amount": _money(a)} for d, t, a in activity[:5]],
    }


# ---------------------------------------------------------------------------------------------
# Trends: sales + expiry for a quick range. today/yesterday -> hourly sales, week (last 7 days) and
# month (last 30 days) -> daily, year (last 12 months) -> monthly. Expiry is bucketed by expiration date.
# ---------------------------------------------------------------------------------------------
RANGES = ("today", "yesterday", "week", "month", "year")


def _month_start(d: date_type, back: int = 0) -> date_type:
    y, m = d.year, d.month - back
    while m <= 0:
        m += 12
        y -= 1
    return date_type(y, m, 1)


def _hour_label(h: int) -> str:
    return f"{h % 12 or 12}{'a' if h < 12 else 'p'}"


@router.get("/trends")
def trends(
    range_: str = Query(default="week", alias="range"),
    tz_offset: int = Query(default=0, ge=-840, le=840),
    user=Depends(current_user),
    db=Depends(get_db),
):
    if range_ not in RANGES:
        raise HTTPException(status_code=422, detail=f"range must be one of: {', '.join(RANGES)}")
    uid = user["id"]
    shift = timedelta(minutes=-tz_offset)
    today = (datetime.now(timezone.utc) + shift).date()

    if range_ in ("today", "yesterday"):
        mode = "hour"
        start = end = today if range_ == "today" else today - timedelta(days=1)
        keys = [str(h) for h in range(24)]
        labels = {str(h): _hour_label(h) for h in range(24)}
        expiry_keys = [start.isoformat()]
        expiry_labels = {start.isoformat(): f"{start:%b} {start.day}"}
    elif range_ in ("week", "month"):
        mode = "day"
        end = today
        start = today - timedelta(days=6 if range_ == "week" else 29)
        days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
        keys = [d.isoformat() for d in days]
        labels = {d.isoformat(): (f"{d:%a}" if range_ == "week" else f"{d:%b} {d.day}") for d in days}
        expiry_keys, expiry_labels = keys, labels
    else:
        mode = "month"
        end = today
        start = _month_start(today, 11)
        months = [_month_start(today, i) for i in range(11, -1, -1)]
        keys = [m.isoformat() for m in months]
        labels = {m.isoformat(): f"{m:%b}" for m in months}
        expiry_keys, expiry_labels = keys, labels

    totals = {k: 0.0 for k in keys}
    counts = {k: 0 for k in keys}
    since = datetime(start.year, start.month, start.day, tzinfo=timezone.utc) - timedelta(days=1)
    until = datetime(end.year, end.month, end.day, tzinfo=timezone.utc) + timedelta(days=2)
    for s in db.execute("SELECT date, total FROM sales WHERE user_id = %s AND date >= %s AND date < %s", (uid, since, until)):
        local = s["date"] + shift
        d = local.date()
        if not (start <= d <= end):
            continue
        key = str(local.hour) if mode == "hour" else (d.isoformat() if mode == "day" else _month_start(d).isoformat())
        totals[key] += float(s["total"])
        counts[key] += 1

    # Expiry: batches still holding stock whose expiration DATE falls inside the range.
    exp_batches = {k: 0 for k in expiry_keys}
    exp_units = {k: 0 for k in expiry_keys}
    items = []
    for b in list_batches(db, uid, today):
        if not b["expiration_date"]:
            continue
        d = date_type.fromisoformat(str(b["expiration_date"])[:10])
        if not (start <= d <= end):
            continue
        key = _month_start(d).isoformat() if mode == "month" else (start.isoformat() if mode == "hour" else d.isoformat())
        exp_batches[key] += 1
        exp_units[key] += b["quantity_remaining"]
        items.append(b)
    items.sort(key=lambda b: (b["expiration_date"], b["product_name"].lower()))

    return {
        "range": range_,
        "from": start.isoformat(),
        "to": end.isoformat(),
        "granularity": mode,
        "sales": [{"key": k, "label": labels[k], "total": round(totals[k], 2), "count": counts[k]} for k in keys],
        "sales_total": round(sum(totals.values()), 2),
        "sales_count": sum(counts.values()),
        "expiry": [{"key": k, "label": expiry_labels[k], "batches": exp_batches[k], "units": exp_units[k]} for k in expiry_keys],
        "expiry_units": sum(exp_units.values()),
        "expiry_batches": sum(exp_batches.values()),
        "expiry_items": items[:6],
    }