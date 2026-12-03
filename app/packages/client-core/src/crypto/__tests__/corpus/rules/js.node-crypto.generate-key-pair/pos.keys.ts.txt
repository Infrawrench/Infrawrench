import { generateKeyPairSync } from "node:crypto";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
