"""Expiration status of a batch. The only place this rule lives.

    days_left = expiration_date - today

    expired        days_left < 0                      (the date has passed)
    expiring_soon  0 <= days_left <= alert_days       (still sellable, but act now)
    safe           days_left > alert_days
    no_expiration  no date recorded -> nothing is calculated

`alert_days` is the product's own `expiration_alert_days`, or the system default
(EXPIRATION_ALERT_DEFAULT_DAYS) when the owner has not set one. There is no universal period.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Optional, Tuple

from .config import settings

EXPIRED = "expired"
EXPIRING_SOON = "expiring_soon"
SAFE = "safe"
NO_EXPIRATION = "no_expiration"
STATUSES = (EXPIRED, EXPIRING_SOON, SAFE, NO_EXPIRATION)
SEVERITY = {EXPIRED: 3, EXPIRING_SOON: 2, SAFE: 1, NO_EXPIRATION: 0}


def local_today(tz_offset: int = 0) -> date:
    """The shop's calendar date. `tz_offset` is JavaScript's getTimezoneOffset() (UTC+7 -> -420)."""
    return (datetime.now(timezone.utc) + timedelta(minutes=-tz_offset)).date()


def effective_alert_days(custom: Optional[int]) -> int:
    return settings.expiration_alert_default_days if custom is None else int(custom)


def classify(expiration_date: Optional[date], alert_days: int, today: date) -> Tuple[str, Optional[int]]:
    """-> (status, days_left). days_left is None when there is no expiration date."""
    if expiration_date is None:
        return NO_EXPIRATION, None
    days_left = (expiration_date - today).days
    if days_left < 0:
        return EXPIRED, days_left
    if days_left <= alert_days:
        return EXPIRING_SOON, days_left
    return SAFE, days_left
