import { expect, test } from "bun:test"
import { Client, type Scope } from "../client"
import { Telemetry } from "../telemetry"
import { Identity } from "../identity"
import { TelemetryEvent } from "../events"

test("hard-off drops allowed, revoked, unscoped, and neutral events without delivery", async () => {
  const requests: string[][] = []
  let checks = 0
  const expiry = { allowed: true }
  const scope = (org: string, state: { allowed: boolean }, fresh = () => true): Scope => ({
    distinctId: `account-${org}`,
    organization: org,
    current: fresh,
    check: async () => {
      checks++
      return state.allowed
    },
  })
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { batch?: { event: string }[] }
      requests.push((body.batch ?? []).map((message) => message.event))
      return new Response(null, { status: 204 })
    },
  })
  Client.init("", { host: server.url.origin, fetchRetryDelay: 0 })
  Client.setEnabled(true)
  Identity.setOrganizationId("selected-other")
  try {
    expect(Client.isDisabled()).toBe(true)
    expect(Client.getClient()).toBeNull()
    expect(Client.isEnabled()).toBe(false)

    const revoked = scope("expired", expiry, () => expiry.allowed)
    expect(Telemetry.track("expired before flush", undefined, revoked)).toBe(false)
    expiry.allowed = false
    expect(Telemetry.track("expired before capture", undefined, revoked)).toBe(false)
    expect(Telemetry.track("unattributed session", undefined, null)).toBe(false)
    expect(Telemetry.track("unattributed session")).toBe(false)
    expect(Telemetry.track(TelemetryEvent.CLI_START)).toBe(false)
    expect(
      Telemetry.track("allow then restrict", { kilocodeOrganizationId: "forged" }, scope("admitted", { allowed: true })),
    ).toBe(false)
    expect(
      Telemetry.track(
        "neutral",
        { kilocodeOrganizationId: "forged", $set: { kilocodeOrganizationId: "forged" } },
        Telemetry.neutral,
      ),
    ).toBe(false)
    expect(Client.capture("direct scoped", { kilocodeOrganizationId: "forged" }, scope("direct", { allowed: true }))).toBe(
      false,
    )
    expect(Client.capture("direct neutral", undefined, Telemetry.neutral)).toBe(false)
    expect(Client.capture("direct unscoped")).toBe(false)

    await expect(Client.shutdown(2000)).resolves.toBeUndefined()
    expect(requests).toEqual([])
    expect(checks).toBe(0)
    expect(Client.getClient()).toBeNull()
  } finally {
    await Client.shutdown()
    Identity.reset()
  }
})

test("runtime opt-in and opt-out are ignored and cannot queue records", async () => {
  const events: string[] = []
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { batch?: { event: string }[] }
      for (const message of body.batch ?? []) events.push(message.event)
      return new Response(null, { status: 204 })
    },
  })
  Client.init("", { host: server.url.origin })
  Client.setEnabled(true)
  try {
    expect(Client.isDisabled()).toBe(true)
    expect(Client.isEnabled()).toBe(false)
    expect(Telemetry.track("before opt-out", undefined, Telemetry.neutral)).toBe(false)
    Client.setEnabled(false)
    expect(Client.isEnabled()).toBe(false)
    expect(Telemetry.track("during opt-out", undefined, Telemetry.neutral)).toBe(false)
    Client.setEnabled(true)
    expect(Client.isEnabled()).toBe(false)
    expect(Telemetry.track("after opt-in", undefined, Telemetry.neutral)).toBe(false)
    await expect(Client.shutdown(2000)).resolves.toBeUndefined()
    expect(events).toEqual([])
    expect(Client.getClient()).toBeNull()
  } finally {
    await Client.shutdown()
  }
})

test("hard-off never consults the account policy and alias cannot deliver", async () => {
  const attempts: string[][] = []
  let checks = 0
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { batch?: { event: string }[] }
      attempts.push((body.batch ?? []).map((message) => message.event))
      return new Response(null, { status: 204 })
    },
  })
  Client.init("", {
    host: server.url.origin,
    fetchRetryDelay: 0,
    policy: async () => {
      checks++
      return () => true
    },
  })
  Client.setEnabled(true)
  try {
    expect(Client.isDisabled()).toBe(true)
    expect(Client.getClient()).toBeNull()
    expect(Client.isEnabled()).toBe(false)
    expect(Telemetry.track("startup", undefined, Telemetry.neutral)).toBe(false)
    expect(Telemetry.track("operation", undefined, { ...Telemetry.neutral, organization: "org" })).toBe(false)
    expect(Client.alias("account", "machine")).toBeUndefined()
    expect(Client.alias("account", "machine", Telemetry.neutral)).toBeUndefined()
    await expect(Client.shutdown(2000)).resolves.toBeUndefined()
    expect(checks).toBe(0)
    expect(attempts).toEqual([])
    expect(Client.getClient()).toBeNull()
  } finally {
    await Client.shutdown()
  }
})
