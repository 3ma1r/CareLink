/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string
  readonly VITE_CARELINK_VAPID_PUBLIC_KEY?: string
  /** Local V2 personal-baseline pilot service. Blank or absent = pilot off. */
  readonly VITE_PERSONAL_ANALYSIS_URL?: string
}
