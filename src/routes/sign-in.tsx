import { createFileRoute, redirect } from '@tanstack/react-router'
export const Route = createFileRoute('/sign-in')({
  beforeLoad: () => {
    throw redirect({ href: '/auth/sign-in' })
  }
})
