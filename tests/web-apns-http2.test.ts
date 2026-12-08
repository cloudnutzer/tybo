import { expect, test } from "bun:test";
import { connect } from "node:http2";
import { apnsFixture } from "./apns-fixture";

test("Bun: node:http2 sendet mit geprüftem TLS-Zertifikat und nutzt dieselbe Sitzung erneut", async () => {
  const fixture = await apnsFixture((stream, headers, body) => {
    expect(headers[":method"]).toBe("POST");
    expect(body).toBe("{}");
    stream.respond({ ":status": 200 });
    stream.end();
  });
  const client = connect(fixture.origin, { ca: fixture.ca });
  try {
    for (let i = 0; i < 2; i++) {
      const code = await new Promise<number>((resolve, reject) => {
        const stream = client.request({ ":method": "POST", ":path": "/3/device/test" });
        stream.on("error", reject);
        stream.on("response", headers => resolve(Number(headers[":status"])));
        stream.resume();
        stream.end("{}");
      });
      expect(code).toBe(200);
    }
    expect(fixture.sessions.size).toBe(1);
  } finally {
    client.close();
    client.destroy();
    await fixture.close();
  }
});
