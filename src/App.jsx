// Login-first boot: PreAuthBoot only loads Supabase + the Login page, then
// lazy-loads the full CRM provider tree once a session exists. This keeps the
// Lovable preview from having to compile the entire app before showing the
// sign-in screen.
export { default } from '@/PreAuthBoot';