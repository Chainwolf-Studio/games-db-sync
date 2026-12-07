import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from x_followers import get_count


class FollowerTests(unittest.IsolatedAsyncioTestCase):
    async def test_cookie_setup_and_zero_count(self):
        account = SimpleNamespace(
            pool=SimpleNamespace(add_account_cookies=AsyncMock()),
            user_by_login=AsyncMock(return_value=SimpleNamespace(followersCount=0)),
        )
        factory = Mock(return_value=account)
        modules = {"twscrape": SimpleNamespace(API=factory), "loguru": SimpleNamespace(logger=SimpleNamespace(remove=Mock()))}
        with patch.dict("sys.modules", modules):
            result = await get_count("nasa", "auth_token=test-token; ct0=test-csrf")
        self.assertEqual(result, {"status": "ok", "count": 0})
        account.pool.add_account_cookies.assert_awaited_once_with("social-sync", "auth_token=test-token; ct0=test-csrf")
        self.assertTrue(factory.call_args.kwargs["raise_when_no_account"])
        self.assertFalse(os.path.exists(os.path.dirname(factory.call_args.args[0])))

    async def test_missing_cookie_and_invalid_profile(self):
        self.assertEqual(await get_count("nasa", "auth_token=test"), {"status": "missing_credentials"})
        self.assertEqual(await get_count("nasa/other", "auth_token=test; ct0=test"), {"status": "invalid_profile"})

    async def test_exception_details_are_not_returned(self):
        factory = Mock(side_effect=RuntimeError("private token must not be returned"))
        modules = {"twscrape": SimpleNamespace(API=factory), "loguru": SimpleNamespace(logger=SimpleNamespace(remove=Mock()))}
        with patch.dict("sys.modules", modules):
            self.assertEqual(await get_count("nasa", "auth_token=test; ct0=test"), {"status": "unavailable"})


if __name__ == "__main__":
    unittest.main()
