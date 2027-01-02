#!/usr/bin/env node
/**
 * CI doctor: phased intake should not rely on legacy monolithic fallback in automation.
 * Set AGENTSTACK_MCP_INTAKE_DISABLE_LEGACY_FALLBACK=1 in CI / doctor matrices.
 * Also fail if operator intake presets request a full/standard consistency.scan.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ci = ['1', 'true', 'yes'].includes(String(process.env.CI || '').trim().toLowerCase());
const doctor = ['1', 'true', 'yes'].includes(
  String(process.env.AGENTSTACK_OPERATOR_DOCTOR || '').trim().toLowerCase(),
);
const disabled = ['1', 'true', 'yes'].includes(
  String(process.env.AGENTSTACK_MCP_INTAKE_DISABLE_LEGACY_FALLBACK || '').trim().toLowerCase(),
);

if ((ci || doctor) && !disabled) {
  console.error(
    'FAIL: set AGENTSTACK_MCP_INTAKE_DISABLE_LEGACY_FALLBACK=1 for CI/doctor intake (Ecosystem Ultra W5)',
  );
  process.exit(1);
}

const presets = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'lib', 'mcpOpPresets.mjs'),
  'utf8',
);
const badProfile = /scan_profile\s*:\s*['"]?(standard|full|graph_health_full)['"]?/i;
for (const [i, line] of presets.split(/\r?\n/).entries()) {
  if (badProfile.test(line)) {
    console.error(
      `FAIL: intake presets must keep consistency.scan lite-only (${i + 1}): ${line.trim()}`,
    );
    process.exit(1);
  }
}
console.log('check-mcp-intake-legacy-fallback: ok');
