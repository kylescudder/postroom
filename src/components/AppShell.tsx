import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  AtSign,
  ChevronRight,
  FileClock,
  LayoutDashboard,
  Mail,
  Moon,
  ShieldCheck,
  SlidersHorizontal,
  Sun
} from 'lucide-react'
import { problemCount, type State } from '@/lib/api'

const AccountMenu = lazy(() =>
  import('./BetterAuthUserMenu').then((module) => ({
    default: module.BetterAuthUserMenu
  }))
)

export type ShellView =
  | 'overview'
  | 'rules'
  | 'runs'
  | 'accounts'
  | 'problems'
  | 'profile'
  | 'not-found'

// The sidebar and title bar every signed-in page shares. Callers own the
// state query: a second observer here would refetch an errored query on every
// mount and loop through the workspace's loading state.
export function AppShell({
  data,
  view,
  section = 'Workspace',
  title,
  children
}: {
  data: State | undefined
  view: ShellView
  section?: string
  title: string
  children: ReactNode
}) {
  const [dark, setDark] = useState(false)
  useEffect(() => {
    const preferred = localStorage.getItem('postroom-theme') === 'dark'
    setDark(preferred)
    document.documentElement.dataset.theme = preferred ? 'dark' : 'light'
  }, [])
  const toggleTheme = () => {
    const value = !dark
    setDark(value)
    document.documentElement.dataset.theme = value ? 'dark' : 'light'
    localStorage.setItem('postroom-theme', value ? 'dark' : 'light')
  }
  const problems = data ? problemCount(data) : 0
  const connected =
    data?.accounts.filter((a) => a.checkStatus === 'ok').length || 0
  return (
    <div className='app-shell'>
      <aside className='sidebar'>
        <Link to='/' className='brand'>
          <span className='brand-mark'>
            <Mail size={24} />
          </span>
          <span>
            Postroom<small>Mail, in order.</small>
          </span>
        </Link>
        <div className='workspace-label'>Workspace</div>
        <nav aria-label='Main navigation'>
          <Link to='/' className={view === 'overview' ? 'active' : ''}>
            <LayoutDashboard size={19} />
            Overview
          </Link>
          <Link
            to='/rules'
            aria-label='Rules'
            className={view === 'rules' ? 'active' : ''}
          >
            <SlidersHorizontal size={19} />
            Rules<span className='nav-count'>{data?.rules.length || 0}</span>
          </Link>
          <Link
            to='/accounts'
            aria-label='Mail accounts'
            className={view === 'accounts' ? 'active' : ''}
          >
            <AtSign size={19} />
            Accounts
            <span className='nav-count'>{data?.accounts.length || 0}</span>
          </Link>
          <Link
            to='/runs'
            aria-label='Run history'
            className={view === 'runs' ? 'active' : ''}
          >
            <FileClock size={19} />
            <span className='nav-label'>Run history</span>
            <span className='nav-short'>Runs</span>
          </Link>
          <Link
            to='/problems'
            aria-label={
              problems === 1 ? 'Problems, 1 open' : `Problems, ${problems} open`
            }
            className={view === 'problems' ? 'active' : ''}
          >
            <AlertTriangle size={19} />
            <span className='nav-label'>Problems</span>
            <span className={'nav-count' + (problems ? ' alert' : '')}>
              {problems}
            </span>
          </Link>
        </nav>
        <div className='sidebar-bottom'>
          <div className='mailbox-note'>
            <span
              className={'connection-dot ' + (connected ? 'connected' : '')}
            />
            <div>
              Mail accounts
              <small>
                {data?.accounts.length
                  ? `${connected} of ${data.accounts.length} connected`
                  : 'None connected yet'}
              </small>
            </div>
          </div>
          <p>
            Every inbox.
            <br />
            Everything in its place.
          </p>
        </div>
      </aside>
      <div className='workspace'>
        <header className='topbar'>
          <span>
            {section} <ChevronRight size={14} />
            <strong>{title}</strong>
          </span>
          <div>
            <button
              onClick={toggleTheme}
              className='icon-button'
              aria-label={dark ? 'Use light theme' : 'Use dark theme'}
            >
              {dark ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            {data ? (
              <Suspense fallback={<Link to='/profile'>Profile</Link>}>
                <AccountMenu />
              </Suspense>
            ) : (
              <Link
                to='/auth/$path'
                params={{ path: 'sign-in' }}
                className='account-link'
              >
                Sign in <ShieldCheck size={16} />
              </Link>
            )}
          </div>
        </header>
        <main className='main-content'>
          {children}
          <footer className='page-footer'>
            <span>Postroom</span>
            <span>Simple rules. A clear paper trail.</span>
          </footer>
        </main>
      </div>
    </div>
  )
}
