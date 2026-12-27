import { StrictMode } from 'react'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import SignupWelcomeToast from '../components/Auth/SignupWelcomeToast'
import { ToastProvider } from '../contexts/ToastContext'
import type { User } from '../types'
import { isSignupReturn, signupWelcomeToast } from '../utils/signupWelcome'

const USER = { id: 1, username: 'maya4', display_name: '', first_name: 'Maya' } as User

function Where() {
  const { pathname, search, hash } = useLocation()
  return <div data-testid="where">{pathname}{search}{hash}</div>
}
const renderAt = (path: string) => render(
  <StrictMode>
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider><SignupWelcomeToast user={USER} /><Where /></ToastProvider>
    </MemoryRouter>
  </StrictMode>,
)

describe('signupWelcomeToast (#1318)', () => {
  it.each([
    [{ display_name: 'Maya Reyes' }, 'Welcome, Maya Reyes'],
    [{}, 'Welcome, Maya'],
    [{ first_name: '' }, 'Welcome, maya4'],
  ])('names the user: %o', (over, title) => {
    expect(signupWelcomeToast({ ...USER, ...over })).toMatchObject({ title, variant: 'success', key: 'signup-welcome', durationMs: 8000 })
  })
  it.each([['?signed_up=1', true], ['?x=2&signed_up=1', true], ['?signed_up=0', false], ['?signed_up', false], ['', false]])(
    'isSignupReturn(%s) is %s', (search, expected) => expect(isSignupReturn(search)).toBe(expected))
})

describe('SignupWelcomeToast (#1318)', () => {
  it('raises the toast once and removes only its own parameter', () => {
    renderAt('/?tab=a&signed_up=1#x')
    expect(screen.getAllByTestId('signup-welcome')).toHaveLength(1)
    expect(screen.getByTestId('signup-welcome')).toHaveTextContent('Your username is @maya4. You can change it in Settings.')
    expect(screen.getByTestId('where')).toHaveTextContent('/?tab=a#x')
  })
  it('leaves a URL that never carried it alone', () => {
    renderAt('/boards/5?sort=due')
    expect(screen.getByTestId('signup-welcome')).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent('/boards/5?sort=due')
  })
})
