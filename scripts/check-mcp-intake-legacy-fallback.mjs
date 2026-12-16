#!/usr/bin/env node
/**
 * CI doctor: phased intake should not rely on legacy monolithic fallback in automation.
 * Set AGENTSTACK_MCP_INTAKE_DISABLE_LEGACY_FALLBACK=1 in CI / doctor matrices.
 */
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
console.log('check-mcp-intake-legacy-fallback: ok');