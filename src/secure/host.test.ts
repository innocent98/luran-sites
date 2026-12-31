// Run: npx tsx --test "src/secure/*.test.ts"
// Which host names are a site's secure address: `<slug>--secure.<sites domain>` and `secure.<customer domain>`.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { isSecureHost, mayBeWebsite } from "./host";

before(() => {
  process.env.SITES_DOMAIN = "sites.test";
});

test("the platform shape and the customer-domain shape are secure hosts", () => {
  for (const h of ["shop--secure.sites.test", "a-b--secure.sites.test", "secure.shop.example", "secure.shop.co.uk", "secure.www.shop.example"]) assert.equal(isSecureHost(h), true, h);
});

test("everything else is a public host", () => {
  for (const h of ["shop.sites.test", "sites.test", "shop.example", "www.shop.example", "securely.shop.example", "shop-secure.sites.test", "secure-shop.sites.test", "shop--secured.sites.test", "shop.secure.example", "www.secure.example.com"])
    assert.equal(isSecureHost(h), false, h);
});

test("two public names that start with `secure` stay public: a platform slug and an apex domain", () => {
  assert.equal(isSecureHost("secure.sites.test"), false, "the slug `secure` under the sites domain is an ordinary site");
  assert.equal(isSecureHost("secure.com"), false, "the API lets a customer connect the apex secure.com as their public domain");
});

test("only a `--secure` name can never be a website: a `secure.` name may be a customer's own domain", () => {
  for (const h of ["secure.com.ng", "secure.shop.example", "shop.example"]) assert.equal(mayBeWebsite(h), true, h);
  for (const h of ["shop--secure.sites.test", "shop--secure.shop.example"]) assert.equal(mayBeWebsite(h), false, h);
});
