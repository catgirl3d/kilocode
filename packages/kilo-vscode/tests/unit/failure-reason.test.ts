import { describe, expect, test } from "bun:test"
import { failureReason } from "../../src/services/cli-backend/failure-reason"

const coded = (message: string, code: string) => Object.assign(new Error(message), { code })

describe("failureReason", () => {
  test("adds the network cause that fetch hides behind a generic message", () => {
    const error = new TypeError("fetch failed", { cause: coded("read ECONNRESET", "ECONNRESET") })
    expect(failureReason(error)).toBe("fetch failed: read ECONNRESET")
  })

  test("adds the code when the cause message does not name it", () => {
    const error = new TypeError("terminated", { cause: coded("other side closed", "UND_ERR_SOCKET") })
    expect(failureReason(error)).toBe("terminated: other side closed (UND_ERR_SOCKET)")
  })

  test("lists every address an aggregate connection failure tried", () => {
    const cause = new AggregateError([
      coded("connect ECONNREFUSED ::1:4096", "ECONNREFUSED"),
      coded("connect ECONNREFUSED 127.0.0.1:4096", "ECONNREFUSED"),
    ])
    expect(failureReason(new TypeError("fetch failed", { cause }))).toBe(
      "fetch failed: connect ECONNREFUSED ::1:4096, connect ECONNREFUSED 127.0.0.1:4096",
    )
  })

  test("describes values that are not errors and stops on a circular cause", () => {
    expect(failureReason("offline")).toBe("offline")
    const loop = new Error("loop")
    loop.cause = loop
    expect(failureReason(loop)).toBe("loop")
  })
})
