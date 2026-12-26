import {randomBytes,scryptSync} from "node:crypto";
import {writeFileSync,existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const env=path.join(root,".env");
if(existsSync(env)){console.error(".env уже существует. Сохранённые настройки не изменены.");process.exit(1)}
const password=randomBytes(24).toString("base64url"),salt=randomBytes(16).toString("hex");
const digest=scryptSync(password,Buffer.from(salt,"hex"),64).toString("hex");
const config=["ADMIN_PASSWORD_HASH="+salt+":"+digest,"HOST=127.0.0.1","PORT=3000","DATABASE_PATH=data/axis.sqlite",
"PUBLIC_ORIGIN=","REGISTRATION_ORIGIN=","ADMIN_ORIGIN=","PUBLIC_DOMAIN=","REGISTER_DOMAIN=","ADMIN_DOMAIN=",
"FORMSPREE_ENDPOINT=https://formspree.io/f/mwlbaqgr",""].join("\n");
writeFileSync(env,config,{flag:"wx",mode:0o600});
console.log("Настройки сохранены в .env. Пароль администратора сохраните сейчас:\n"+password+"\nЗапуск: node server.mjs");
