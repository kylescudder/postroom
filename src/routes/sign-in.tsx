import { createFileRoute, Link } from '@tanstack/react-router'
import { ClerkProvider, SignIn } from '@clerk/tanstack-react-start'
export const Route = createFileRoute('/sign-in')({ component: SignInPage })
function SignInPage() {
  return (
    <main className='auth-page'>
      <Link to='/' className='brand'>
        Postroom<span>Mail, in order.</span>
      </Link>
      <ClerkProvider
        publishableKey={import.meta.env.VITE_CLERK_PUBLISHABLE_KEY}
      >
        <SignIn routing='hash' forceRedirectUrl='/' signUpUrl={undefined} />
      </ClerkProvider>
    </main>
  )
}
