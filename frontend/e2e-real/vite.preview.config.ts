/**
 * `vite preview` for the real-backend suite only: the production build served
 * with the Referrer-Policy the bundled nginx configs send (#1531), which
 * connect-account.spec.ts asserts on the document (#3146).
 */
import { defineConfig, mergeConfig } from 'vite'
import base from '../vite.config'

export default mergeConfig(base, defineConfig({ preview: { headers: { 'Referrer-Policy': 'same-origin' } } }))
