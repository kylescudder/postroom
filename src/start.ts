import { createCsrfMiddleware, createStart } from '@tanstack/react-start'
import { clerkMiddleware } from '@clerk/tanstack-react-start/server'
export const startInstance = createStart(() => ({
  requestMiddleware: [
    createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === 'serverFn' }),
    clerkMiddleware({
      authorizedParties: [process.env.APP_ORIGIN || 'http://localhost:3016'],
      jwtKey: process.env.CLERK_JWT_KEY
    })
  ]
}))
