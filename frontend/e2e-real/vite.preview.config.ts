/**
 * `vite preview` for the real-backend suite only: the production build served
 * with the Referrer-Policy the bundled nginx configs send (#1531), which
 * connect-account.spec.ts asserts on the document (#3146).
 */
import { defineConfig, mergeConfig } from 'vite'
import base from '../vite.config'

// vite preview allows *.localhost by itself; another two-hostname domain
// (E2E_SPLIT_DOMAIN, #3579) has to be named.
const splitDomain = process.env.E2E_SPLIT_DOMAIN

export default mergeConfig(base, defineConfig({
  preview: {
    headers: { 'Referrer-Policy': 'same-origin' },
    ...(splitDomain ? { allowedHosts: [`app.${splitDomain}`] } : {}),
  },
}))
