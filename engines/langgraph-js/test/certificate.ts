import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";

const der = (tag: number, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const hex = (text: string) => Buffer.from(text, "hex");
const date = (offsetMs: number) => der(0x17, Buffer.from(`${new Date(Date.now() + offsetMs).toISOString().replace(/[-:T]/g, "").slice(2, 14)}Z`));

/** A new certificate for a DNS name, signed by its own key, so that no private key is kept in the repository. */
export function selfSigned(name: string, validForMs = 3_600_000): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const algorithm = sequence(der(0x06, hex("2a8648ce3d040302"))); // ecdsa-with-SHA256
  const subject = sequence(der(0x31, sequence(der(0x06, hex("550403")), der(0x0c, Buffer.from(name)))));
  const names = sequence(der(0x06, hex("551d11")), der(0x04, sequence(der(0x82, Buffer.from(name)))));
  const content = sequence(
    der(0xa0, der(0x02, hex("02"))), der(0x02, Buffer.concat([hex("01"), randomBytes(8)])), algorithm, subject,
    sequence(date(-7_200_000), date(validForMs)), subject, publicKey.export({ type: "spki", format: "der" }), der(0xa3, sequence(names)),
  );
  const signature = createSign("sha256").update(content).sign(privateKey);
  const cert = sequence(content, algorithm, der(0x03, hex("00"), signature)).toString("base64").replace(/.{64}/g, "$&\n");
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }) as string, cert: `-----BEGIN CERTIFICATE-----\n${cert}\n-----END CERTIFICATE-----\n` };
}
