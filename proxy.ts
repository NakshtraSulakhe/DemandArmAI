import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { consoleSessionToken, verifySessionToken } from '@/lib/security/session';

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  if (
    path.startsWith('/api/auth') ||
    path.startsWith('/api/health') ||
    path.startsWith('/api/webhooks')
  ) {
    return NextResponse.next();
  }

  if (!path.startsWith('/api/')) return NextResponse.next();

  const password = process.env.ADMIN_PASSWORD;
  const sessionCookie = request.cookies.get('qa_session')?.value;
  if (
    sessionCookie &&
    (verifySessionToken(sessionCookie) !== null || (password && sessionCookie === consoleSessionToken(password)))
  ) {
    return NextResponse.next();
  }

  return NextResponse.json({ success: false, error: 'Sign in required.' }, { status: 401 });
}

export const config = {
  matcher: ['/api/:path*'],
};
