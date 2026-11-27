// fork_change - new file
import type { KiloPassState, ProfileData } from "../types/messages"
import { allowsPersonal } from "../components/profile/organization"

// The profile card is shown for personal accounts even without a pass, so the
// card and the ring must share the visibility rule but not the pass nullability.
export const showsKiloPass = (data: ProfileData | null | undefined): boolean =>
  !!data && (data.policyOrganization === true || ((data.currentOrgId ?? null) === null && allowsPersonal(data)))

export const visibleKiloPass = (data: ProfileData | null | undefined): KiloPassState | undefined => {
  if (!showsKiloPass(data)) return undefined
  return data?.kiloPass ?? undefined
}
