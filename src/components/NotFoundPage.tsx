import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { MailQuestionMark } from 'lucide-react'
import { AppShell } from '@/components/AppShell'
import { stateQuery } from '@/lib/api'

// Unknown URLs. Only signed-in admins reach it: the root route sends anyone
// else to sign-in first.
export function NotFoundPage() {
  const { data } = useQuery(stateQuery)
  return (
    <AppShell data={data} view='not-found' title='Page not found'>
      <div className='page-heading'>
        <div>
          <h1>This page doesn’t exist</h1>
          <p>Check the address, or go back to your overview.</p>
        </div>
      </div>
      <div className='welcome-panel'>
        <span className='large-mail'>
          <MailQuestionMark size={34} />
        </span>
        <p>Nothing is filed at this address.</p>
        <Link to='/' className='button primary'>
          Back to the overview
        </Link>
      </div>
    </AppShell>
  )
}
