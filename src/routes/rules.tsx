import { createFileRoute } from '@tanstack/react-router'
import { Postroom } from '../components/Postroom'
export const Route = createFileRoute('/rules')({
  component: () => <Postroom view='rules' />
})
