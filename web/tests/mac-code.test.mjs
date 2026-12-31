import test from "node:test";
import assert from "node:assert/strict";
import { macLink } from "../src/mac-code.ts";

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
