// Apply one narrow compatibility change to the freshly copied, pinned runtime.
// Fail closed if the known upstream request shape changes; no fuzzy patching.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const path = process.argv[2];
const source = readFileSync(path, 'utf8');
const expectedSource = '4619a14d83e7e7dbad1cdad6d5f143df21f064490becf5b9b869e402fe6e87f3';
if (createHash('sha256').update(source).digest('hex') !== expectedSource) {
  throw new Error('Agentic Web runtime changed; review the Luna compatibility overlay.');
}
const needle = '    if (tools && tools.length) {\n      body.tools = tools;\n      body.tool_choice = "auto";\n    }\n';
const overlay = `    // Roppo: Luna function calling on Chat Completions requires reasoning none.
    // Scope provider-specific parameters to the explicitly configured route/model.
    if (this.baseUrl === "https://api.openai.com/v1" && model === "gpt-6-luna") {
      body.reasoning_effort = "none";
    } else if (this.baseUrl === "https://openrouter.ai/api/v1" && model === "openai/gpt-6-luna") {
      body.reasoning = { effort: "none" };
      body.provider = { only: ["openai"], allow_fallbacks: false, require_parameters: true };
    }
`;
if (source.split(needle).length !== 2) throw new Error('Expected one body construction site.');
writeFileSync(path, source.replace(needle, needle + overlay));
