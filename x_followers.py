"""Read an X follower count using a temporary, cookie-authenticated account pool."""

import asyncio
import json
import os
import re
import sys
import tempfile
from http.cookies import SimpleCookie


async def get_count(handle, cookies):
    if not re.fullmatch(r"[A-Za-z0-9_]{1,15}", handle):
        return {"status": "invalid_profile"}
    try:
        parsed = SimpleCookie()
        parsed.load(cookies)
        if not all(name in parsed and parsed[name].value for name in ("auth_token", "ct0")):
            return {"status": "missing_credentials"}
        from twscrape import API
        from loguru import logger

        logger.remove()
        with tempfile.TemporaryDirectory(prefix="social-x-", dir=os.environ.get("RUNNER_TEMP") or None) as directory:
            api = API(os.path.join(directory, "accounts.db"), raise_when_no_account=True, wait_timeout=5)
            await api.pool.add_account_cookies("social-sync", cookies)
            user = await asyncio.wait_for(api.user_by_login(handle), timeout=30)
            if user is None:
                return {"status": "not_found"}
            value = user.followersCount
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                return {"status": "ok", "count": value}
    except Exception:
        # Never serialize exceptions, cookies, account records, or API responses.
        return {"status": "unavailable"}
    return {"status": "unavailable"}


if __name__ == "__main__":
    try:
        result = asyncio.run(get_count(sys.argv[1] if len(sys.argv) > 1 else "", os.environ.get("X_COOKIES", "")))
    except Exception:
        result = {"status": "unavailable"}
    print(json.dumps(result))
