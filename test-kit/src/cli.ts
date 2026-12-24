#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { startMockPsap } from "./server.js";
import { formatReport, validateEmergencyEmail, validateHttps, validatePidf, validateSms } from "./validate.js";

function usage(): never {
  process.stderr.write(`Usage:
  aml-mock-psap serve
  aml-mock-psap sms '<AML SMS>'
  aml-mock-psap https <file.json|file.form>
  aml-mock-psap pidf <file.xml>
  aml-mock-psap email <file.eml>
`);
  process.exit(2);
}

const [, , command, argument] = process.argv;
if (!command) usage();

if (command === "serve") {
  startMockPsap();
} else if (command === "sms" && argument) {
  const result = validateSms(argument);
  process.stdout.write(`${formatReport("ETSI TS 103 625 SMS", result)}\n`);
  process.exit(result.ok ? 0 : 1);
} else if (command === "https" && argument) {
  const body = readFileSync(argument, "utf8");
  const result = validateHttps(body, body.trim().startsWith("{") ? "application/json" : "application/x-www-form-urlencoded");
  process.stdout.write(`${formatReport("ETSI TS 103 625 HTTPS", result)}\n`);
  process.exit(result.ok ? 0 : 1);
} else if (command === "pidf" && argument) {
  const result = validatePidf(readFileSync(argument, "utf8"));
  process.stdout.write(`${formatReport("SIP PIDF-LO", result)}\n`);
  process.exit(result.ok ? 0 : 1);
} else if (command === "email" && argument) {
  const result = validateEmergencyEmail(readFileSync(argument, "utf8"));
  process.stdout.write(`${formatReport("Emergency email", result)}\n`);
  process.exit(result.ok ? 0 : 1);
} else {
  usage();
}
