import test from "node:test";
import assert from "node:assert/strict";
import { macLink, isMacPage } from "../src/mac-code.ts";

test("Mac menu codes map to private bridge links", () => {
  for (const [code, ip] of Object.entries({
    " Z6J ": "192.168.178.27",
    "001": "192.168.0.1",
    "1ekf": "192.168.255.255",
    "1ekg": "172.16.0.0",
    nvnj: "172.31.255.255",
    nvnk: "10.0.0.0",
    anh1b: "10.255.255.255",
  }))
    assert.equal(macLink(code), "https://" + ip + ":8443/mac/");
  for (const code of ["", "hi", "z6!", "0z6j", "anh1c", "zzzzz", "123456"])
    assert.equal(macLink(code), undefined);
});

test("reconnect only on the selected Mac's managed page", () => {
  const link = macLink("z6j");
  assert.ok(isMacPage(new URL(link + "#mac"), link));
  assert.ok(!isMacPage(new URL(macLink("001")), link));
  assert.ok(!isMacPage(new URL("/", link), link));
  assert.ok(!isMacPage(new URL("http://192.168.178.27:8443/mac/"), link));
});
