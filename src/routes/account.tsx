import { createFileRoute, Link } from '@tanstack/react-router'
import {
  ClerkProvider,
  UserProfile,
  SignOutButton
} from '@clerk/tanstack-react-start'
export const Route = createFileRoute('/account')({ component: Account })
function Account() {
  return (
    <main className='auth-page'>
      <Link to='/' className='brand'>
        Postroom<span>Back to workspace</span>
      </Link>
      <ClerkProvider
        publishableKey={import.meta.env.VITE_CLERK_PUBLISHABLE_KEY}
      >
        <UserProfile routing='hash' />
        <SignOutButton redirectUrl='/'>
          <button className='button secondary'>Sign out</button>
        </SignOutButton>
      </ClerkProvider>
    </main>
  )
}
