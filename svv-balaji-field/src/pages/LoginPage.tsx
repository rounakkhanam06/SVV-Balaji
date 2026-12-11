import { Alert, Button, Form, Input, Typography } from 'antd';
import { useState } from 'react';
import { apiErrorMessage } from '@shared/api/client';
import { useAuth } from '@shared/auth/useAuth';

/**
 * The field app's own sign-in.
 *
 * Same credentials as the admin panel — one backend, one users table, one
 * password. What differs is where the session is kept: this app stores its
 * refresh token under its own key (see shared/config.ts), because the two apps
 * share an origin and the backend holds one refresh hash per user. Without
 * separate keys, signing in here would silently end an admin session in another
 * tab.
 *
 * The logo sits on a white disc: the mark is dark green on green and vanishes
 * against this background without one.
 */
export function LoginPage() {
  const { login } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onFinish = async (values: { email: string; password: string }) => {
    setSubmitting(true);
    setError(null);
    try {
      await login(values.email, values.password);
    } catch (caught) {
      setError(apiErrorMessage(caught, 'Could not sign in. Check the email and password.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100dvh',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: 24,
        paddingTop: 'calc(32px + env(safe-area-inset-top))',
        paddingBottom: 'calc(32px + env(safe-area-inset-bottom))',
        background:
          'radial-gradient(120% 80% at 50% 0%, #22874a 0%, #14603180 45%, transparent 100%), linear-gradient(170deg, #17703a 0%, #0e4423 100%)',
        backgroundColor: '#0e4423',
      }}
    >
      <div style={{ width: '100%', maxWidth: 400, margin: '0 auto' }}>
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <div
            style={{
              width: 104,
              height: 104,
              margin: '0 auto 18px',
              borderRadius: '50%',
              background: '#fff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 10,
              boxShadow: '0 10px 30px rgba(0,0,0,0.28), 0 0 0 6px rgba(255,255,255,0.12)',
            }}
          >
            <img
              src={`${import.meta.env.BASE_URL}svv-balaji.png`}
              alt="SVV Balaji"
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          </div>

          <Typography.Title
            level={2}
            style={{ color: '#fff', margin: 0, fontWeight: 700, letterSpacing: '-0.02em' }}
          >
            SVV Balaji
          </Typography.Title>

          <span
            style={{
              display: 'inline-block',
              marginTop: 10,
              padding: '4px 14px',
              borderRadius: 999,
              background: 'rgba(255,255,255,0.14)',
              border: '1px solid rgba(255,255,255,0.22)',
              color: 'rgba(255,255,255,0.92)',
              fontSize: 13,
              fontWeight: 500,
              letterSpacing: '0.02em',
            }}
          >
            Field Executive
          </span>
        </div>

        <div
          style={{
            background: '#fff',
            borderRadius: 18,
            padding: 24,
            boxShadow: '0 18px 44px rgba(0,0,0,0.26)',
          }}
        >
          <Form layout="vertical" onFinish={onFinish} requiredMark={false} size="large">
            <Form.Item
              name="email"
              label="Email"
              rules={[{ required: true, message: 'Enter your email' }]}
            >
              <Input
                type="email"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                placeholder="you@svvbalaji.com"
                style={{ borderRadius: 10 }}
              />
            </Form.Item>

            <Form.Item
              name="password"
              label="Password"
              rules={[{ required: true, message: 'Enter your password' }]}
            >
              <Input.Password
                autoComplete="current-password"
                placeholder="••••••••"
                style={{ borderRadius: 10 }}
              />
            </Form.Item>

            {error ? (
              <Form.Item>
                <Alert type="error" showIcon message={error} />
              </Form.Item>
            ) : null}

            <Button
              type="primary"
              htmlType="submit"
              block
              size="large"
              loading={submitting}
              style={{ height: 48, borderRadius: 10, fontWeight: 600, marginTop: 4 }}
            >
              Sign in
            </Button>
          </Form>
        </div>

        <Typography.Paragraph
          style={{
            color: 'rgba(255,255,255,0.65)',
            fontSize: 12,
            textAlign: 'center',
            marginTop: 20,
            marginBottom: 0,
          }}
        >
          Managers and office staff sign in at the main panel instead.
        </Typography.Paragraph>
      </div>
    </div>
  );
}
