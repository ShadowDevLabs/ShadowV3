import test from "node:test";
import assert from "node:assert/strict";
import { blockedSignupName } from "./username.mjs";

test("rejects slurs in new handles, including disguised and embedded forms", () => {
  for (const name of [
    "nigger", "niggerbitch", "niggernigger", "ligmanigger892", "xNiGgA99",
    "n_1_9_9_3_r", "faggot6767676", "xF4_GG07x", "fag", "f_a_g123", "xx_fag_99",
  ]) assert.equal(blockedSignupName(name), true, name);
});

test("allows unrelated names and unrequested terms", () => {
  for (const name of ["Nigerian", "night", "snickered", "leafagent", "fagan", "retardbob"])
    assert.equal(blockedSignupName(name), false, name);
});
