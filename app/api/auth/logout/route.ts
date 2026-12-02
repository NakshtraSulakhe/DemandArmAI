import { NextResponse } from 'next/server';

export async function POST(req: Request) {
  const forwardedProto = (req.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  const isHttps = forwardedProto === 'https' || req.url.startsWith('https://');
  const response = NextResponse.json({ success: true });
  response.cookies.set('qa_session', '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
    path: '/',
    maxAge: 0,
  });
  return response;
}
