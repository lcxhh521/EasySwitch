import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

export interface BackupFile {
  v: 1;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

export function encryptBackup(json: string, passphrase: string): BackupFile {
  if (passphrase.length < 8) throw new Error("口令至少 8 个字符");
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(json, "utf8"), cipher.final()]);
  return {
    v: 1,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

export function decryptBackup(file: BackupFile, passphrase: string): string {
  if (file?.v !== 1 || !file.salt || !file.iv || !file.tag || !file.data) throw new Error("这份备份不完整");
  const key = scryptSync(passphrase, Buffer.from(file.salt, "base64"), 32);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(file.iv, "base64"));
  decipher.setAuthTag(Buffer.from(file.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(file.data, "base64")), decipher.final()]).toString("utf8");
}
