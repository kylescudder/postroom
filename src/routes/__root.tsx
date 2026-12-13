import {
  createRootRoute,
  HeadContent,
  Outlet,
  redirect,
  Scripts
} from '@tanstack/react-router'
import { getViewer } from '@/lib/viewer'
import css from '../styles.css?url'
import { NotFoundPage } from '../components/NotFoundPage'
export const Route = createRootRoute({
  // Guard every application page before SSR and client navigation, including
  // Profile and unknown URLs. Authentication and recovery must stay reachable,
  // as must the old /sign-in address, which only forwards to them.
  beforeLoad: async ({ location }) => {
    if (
      location.pathname.startsWith('/auth/') ||
      location.pathname === '/sign-in'
    )
      return
    if (!(await getViewer())) {
      throw redirect({
        statusCode: 302,
        href:
          '/auth/sign-in?redirectTo=' +
          encodeURIComponent(location.pathname + location.searchStr)
      })
    }
  },
  head: () => ({
    meta: [
      { charSet: 'UTF-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1.0' },
      { title: 'Postroom — rules & runs' },
      { name: 'theme-color', content: '#214f9b' }
    ],
    links: [
      { rel: 'stylesheet', href: css },
      { rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }
    ]
  }),
  component: Outlet,
  notFoundComponent: NotFoundPage,
  shellComponent: ({ children }) => (
    <html lang='en'>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
})
