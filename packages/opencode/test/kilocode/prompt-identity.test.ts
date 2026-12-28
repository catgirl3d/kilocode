import { describe, expect, test } from "bun:test"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import type { Provider } from "../../src/provider/provider"
import { SystemPrompt } from "../../src/session/system"
import PROMPT_ANTHROPIC from "../../src/session/prompt/anthropic.txt"
import PROMPT_DEFAULT from "../../src/session/prompt/default.txt"
import PROMPT_BEAST from "../../src/session/prompt/beast.txt"
import PROMPT_CODEX from "../../src/session/prompt/codex.txt"
import PROMPT_GEMINI from "../../src/session/prompt/gemini.txt"
import PROMPT_GPT from "../../src/session/prompt/gpt.txt"
import PROMPT_GPT55 from "../../src/session/prompt/kilocode-gpt-5.5.txt"
import PROMPT_KIMI from "../../src/session/prompt/kimi.txt"
import PROMPT_LING from "../../src/session/prompt/ling.txt"
import PROMPT_META from "../../src/session/prompt/meta.txt"
import PROMPT_TRINITY from "../../src/session/prompt/trinity.txt"

const base: Provider.Model = {
  id: ModelV2.ID.make("test-model"),
  providerID: ProviderV2.ID.make("test"),
  api: {
    id: "test-model",
    url: "https://example.com/v1",
    npm: "@ai-sdk/openai",
  },
  name: "Test model",
  capabilities: {
    temperature: true,
    reasoning: false,
    attachment: false,
    toolcall: true,
    input: { text: true, audio: false, image: false, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
    interleaved: false,
  },
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 128_000, output: 32_000 },
  status: "active",
  options: {},
  headers: {},
  release_date: "2026-01-01",
}

function make(input: {
  prompt?: Provider.Model["prompt"]
  id?: string
  npm?: string
  providerID?: string
}): Provider.Model {
  return {
    ...base,
    id: ModelV2.ID.make(input.id ?? "test-model"),
    providerID: ProviderV2.ID.make(input.providerID ?? "test"),
    prompt: input.prompt,
    api: { ...base.api, id: input.id ?? "test-model", npm: input.npm ?? base.api.npm },
  }
}

const models = [
  ["prompt anthropic", make({ prompt: "anthropic", id: "gpt-5.5" }), PROMPT_ANTHROPIC],
  ["prompt anthropic_without_todo", make({ prompt: "anthropic_without_todo", id: "claude-sonnet-4" }), PROMPT_DEFAULT],
  ["prompt beast", make({ prompt: "beast", id: "gemini-2.5-pro" }), PROMPT_BEAST],
  ["prompt codex", make({ prompt: "codex", id: "claude-sonnet-4" }), PROMPT_CODEX],
  ["prompt gemini", make({ prompt: "gemini", id: "gpt-5.5" }), PROMPT_GEMINI],
  ["prompt gpt55", make({ prompt: "gpt55", id: "gpt-5.5" }), PROMPT_GPT55],
  ["prompt ling", make({ prompt: "ling", id: "claude-sonnet-4" }), PROMPT_LING],
  ["prompt trinity", make({ prompt: "trinity", id: "gpt-5.5" }), PROMPT_TRINITY],
  [
    "prompt precedence codex with kimi provider",
    make({ prompt: "codex", id: "gemini-2.5-pro", providerID: "moonshotai" }),
    PROMPT_CODEX,
  ],
  ["gpt-4 heuristic", make({ id: "gpt-4.1" }), PROMPT_BEAST],
  ["o1 heuristic", make({ id: "o1-mini" }), PROMPT_BEAST],
  ["o3 heuristic", make({ id: "o3-mini" }), PROMPT_BEAST],
  ["codex heuristic", make({ id: "gpt-5.2-codex" }), PROMPT_CODEX],
  ["gpt-5.2 heuristic", make({ id: "gpt-5.2" }), PROMPT_GPT],
  ["gpt-5.5 heuristic", make({ id: "gpt-5.5" }), PROMPT_GPT],
  ["claude heuristic", make({ id: "claude-sonnet-4", npm: "@ai-sdk/anthropic" }), PROMPT_ANTHROPIC],
  ["gemini heuristic", make({ id: "gemini-2.5-pro", npm: "@ai-sdk/google" }), PROMPT_GEMINI],
  ["trinity heuristic", make({ id: "TRINITY-v1" }), PROMPT_TRINITY],
  ["kimi id heuristic", make({ id: "kimi-k2" }), PROMPT_KIMI],
  ["kimi-for-coding provider heuristic", make({ providerID: "kimi-for-coding" }), PROMPT_KIMI],
  ["moonshotai provider heuristic", make({ providerID: "moonshotai" }), PROMPT_KIMI],
  ["moonshotai-cn provider heuristic", make({ providerID: "moonshotai-cn" }), PROMPT_KIMI],
  ["ling heuristic", make({ id: "ling-2" }), PROMPT_LING],
  ["muse-glimmer heuristic", make({ id: "muse-glimmer" }), PROMPT_META.replaceAll("{{MODEL_NAME}}", "Muse Glimmer")],
  ["muse-spark heuristic", make({ id: "muse-spark" }), PROMPT_META.replaceAll("{{MODEL_NAME}}", "Muse Spark")],
  ["unknown heuristic", make({ id: "unknown-model" }), PROMPT_DEFAULT],
  ["deepseek heuristic", make({ id: "deepseek-v4.1-flash" }), PROMPT_DEFAULT],
] as const

const banned = [
  "You are Kilo",
  "You are opencode",
  "Your name is opencode",
  "interactive CLI tool",
  "interactive CLI agent",
  "interactive general AI agent",
  "the best coding agent on the planet",
  "highly skilled software engineer",
  "deeply pragmatic, effective software engineer",
  "AI coding agent",
  "You are an agent -",
  "You are a highly capable and autonomous agent",
  "highly sophisticated coding agent",
  "NOT engage in a back and forth conversation",
  "NOT be conversational",
  "pointless back and forth",
  "intellectual partner",
]

const bannedTone = [
  /tone\s*(and|&|–|-)\s*style/i,
  /professional objectivity/i,
  /fewer than \d+ lines/i,
  /one word answers are best/i,
  /keep your responses short/i,
  /no chitchat/i,
  /should not answer with unnecessary preamble or postamble/i,
  /avoid conversational filler, preambles.*postambles/i,
  /fewer than \d+ lines, no preamble, no postamble/i,
  /no preamble or postamble\.\s*never write ["']the answer is/i,
  /minimize output tokens/i,
  /presenting your work/i,
  /final answer structure/i,
  /communication guidelines/i,
  /always tell the user what you are going to do/i,
  /your thinking should be thorough/i,
  /casual, friendly yet professional/i,
  /friendly coding teammate/i,
  /only use emojis? if the user explicitly requests it/i,
  /only use emojis? if explicitly requested/i,
  /avoid using emojis? in all communication unless (?:asked|requested by the user or required by the task)/i,
  /don[’']t use emojis? or em dashes unless explicitly instructed/i,
]

describe("provider prompt templates keep persona out of model instructions", () => {
  test.each(models)("provider template for %s is the expected template", (_label, model, expected) => {
    expect(SystemPrompt.provider(model)).toEqual([expected])
  })

  test.each(models)("provider template for %s has no identity or persona duplication", (_label, model) => {
    const text = SystemPrompt.provider(model).join("\n")
    const normalized = text.replace(/\s+/g, " ")

    expect(text.length).toBeGreaterThan(0)
    for (const phrase of banned) expect(text).not.toContain(phrase)
    for (const pattern of bannedTone) expect(normalized).not.toMatch(pattern)
  })

  test("combining soul with each provider template yields exactly one persona", () => {
    for (const [, model] of models) {
      const combined = [SystemPrompt.soul(), ...SystemPrompt.provider(model)].join("\n")

      expect(combined.split("intellectual partner")).toHaveLength(2)
      expect(combined).not.toContain("interactive CLI tool")
    }
  })

  test("kimi template keeps system reminders authoritative, because mode switches arrive through them", () => {
    expect(PROMPT_KIMI).toContain("authoritative system directives that you MUST follow")
  })

  test("meta templates substitute both model names", () => {
    expect(PROMPT_META).toContain("{{MODEL_NAME}}")
    expect(SystemPrompt.provider(make({ id: "muse-glimmer" }))[0]).toContain("Muse Glimmer")
    expect(SystemPrompt.provider(make({ id: "muse-spark" }))[0]).toContain("Muse Spark")
  })
})

describe("Kilo soul", () => {
  test("defines a partner persona instead of the tool and anti-conversation framing", () => {
    const text = SystemPrompt.soul()

    expect(text).toContain("senior software engineer")
    expect(text).toContain("intellectual partner")
    expect(text).toContain("Practice radical candor")
    expect(text).toContain("`question`")
    expect(text).toContain("Asking early is normal work")
    expect(text).toContain("If another agent gave you the task")
    expect(text).toContain("Only use emojis if the user explicitly requests it")
    expect(text).toContain("For casual chat, just chat.")
    expect(text).not.toContain("NOT engage in a back and forth conversation")
    expect(text).not.toContain("NOT be conversational")
    expect(text).not.toContain("pointless back and forth")
    expect(text).not.toContain("highly skilled software engineer")
  })
})
