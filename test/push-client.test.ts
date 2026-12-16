import { test } from "node:test";
import assert from "node:assert/strict";
import { pushState, urlBase64ToUint8Array } from "../web/src/push-state.ts";

test("decodifica claves base64url con y sin relleno", () => {
  assert.deepEqual([...urlBase64ToUint8Array("BP_-AA")], [4, 255, 254, 0]);
  assert.deepEqual([...urlBase64ToUint8Array("BP_-AA==")], [4, 255, 254, 0]);
  assert.deepEqual([...urlBase64ToUint8Array("")], []);
});

test("estado: soporte y permiso preceden a la suscripción", () => {
  assert.equal(pushState(false, "denied", true), "unsupported");
  assert.equal(pushState(true, "denied", true), "denied");
  assert.equal(pushState(true, "default", false), "off");
  assert.equal(pushState(true, "granted", false), "off");
  assert.equal(pushState(true, "granted", true), "on");
});

import { pushDeniedLabel } from "../web/src/push-state.ts";

test("avisos: el texto de bloqueo habla de iOS solo en un iPhone o iPad", () => {
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const ipadDesktop = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  const chromeMac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  const android = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  assert.equal(pushDeniedLabel(iphone, "iPhone", 5), "Bloqueados en Ajustes de iOS");
  assert.equal(pushDeniedLabel(ipadDesktop, "MacIntel", 5), "Bloqueados en Ajustes de iOS", "iPadOS se presenta como Mac con pantalla táctil");
  assert.equal(pushDeniedLabel(chromeMac, "MacIntel", 0), "Bloqueados en los ajustes del navegador");
  assert.equal(pushDeniedLabel(android, "Linux armv81", 0), "Bloqueados en los ajustes del navegador");
});
