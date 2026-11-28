# 0007. The answer's schema goes in the prompt

> **TL;DR:** When the endpoint has no structured outputs, mailroom asks for plain JSON, puts
> the JSON Schema of the answer in the model's instructions and checks the answer itself.
> With structured outputs, the endpoint enforces the schema.

Accepted · November 2026

## Context

mailroom talks to any OpenAI-compatible endpoint. Some take a JSON Schema in the request and
hold the model to it; others only offer JSON mode. In the first real run, with Mistral Large 4
on NVIDIA's API, the AI SDK sent JSON mode and dropped the schema with a warning. The model never
saw the field names, answered with its own, and every email failed with "response did not match
schema".

## Decision

- `MODEL_JSON_SCHEMA=true`: the request carries the schema, and the endpoint enforces it.
- `MODEL_JSON_SCHEMA=false`, the default: the request asks for JSON without a schema, so the SDK
  has nothing to drop, and the system prompt ends with the schema, generated from the same Zod
  definition the answer is checked against.
- An answer wrapped in a code fence or a sentence is recovered when the object inside passes the
  schema. An answer that does not fit fails with the fields that are wrong, for the log and the
  page.

## Alternatives considered

- **Requiring structured outputs.** It would rule out many free and open models.
- **Describing the fields in prose.** It drifts from the schema the answer is checked against;
  the generated JSON Schema cannot.
- **Silencing the warning.** It would hide that the request asked for something the endpoint
  ignores.

## Consequences

- The same code works with endpoints with and without structured outputs; switching is one
  setting.
- The instructions are longer by the size of the schema.
- Tests check both requests: no schema in plain JSON mode, the schema with structured outputs.
