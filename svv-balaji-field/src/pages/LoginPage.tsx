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
 * Layout notes, because phones make this fiddly:
 *  - The page is white; the green is the form panel itself, running full-bleed
 *    from the top. The logo sits inside that panel on a white disc — the mark is
 *    dark green and disappears on green without one.
 *  - The panel scrolls, and focusing a field scrolls it to the middle of what is
 *    left of the viewport. On Android the keyboard shrinks the viewport, so
 *    100dvh plus the scroll keeps every field reachable; on iOS the keyboard
 *    overlays it instead, which is what the generous bottom padding is for.
 */
const SCROLL_INTO_VIEW_DELAY_MS = 300;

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

  // Wait for the keyboard to finish animating in, then bring the field up.
  const keepVisible = (event: React.FocusEvent<HTMLElement>) => {
    const target = event.currentTarget;
    window.setTimeout(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, SCROLL_INTO_VIEW_DELAY_MS);
  };

  return (
    <div className="field-login">
      <style>{`
        .field-login {
          min-height: 100dvh;
          background: #fff;
          display: flex;
          justify-content: center;
          align-items: stretch;
        }
        .field-login__panel {
          width: 100%;
          max-width: 460px;
          min-height: 100dvh;
          display: flex;
          flex-direction: column;
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
          background: linear-gradient(170deg, #1a7b40 0%, #0f4a26 100%);
          background-color: #0f4a26;
          padding: calc(40px + env(safe-area-inset-top)) 24px
                   calc(160px + env(safe-area-inset-bottom));
        }
        .field-login .ant-form-item-label > label {
          color: rgba(255, 255, 255, 0.92);
          font-weight: 500;
        }
        .field-login .ant-input,
        .field-login .ant-input-affix-wrapper {
          border-radius: 12px;
          border: 1px solid rgba(255, 255, 255, 0.25);
          background: rgba(255, 255, 255, 0.97);
          padding-top: 10px;
          padding-bottom: 10px;
        }
        .field-login .ant-input:focus,
        .field-login .ant-input-focused,
        .field-login .ant-input-affix-wrapper:focus,
        .field-login .ant-input-affix-wrapper-focused {
          background: #fff;
          border-color: #fff;
          box-shadow: 0 0 0 3px rgba(255, 255, 255, 0.28);
        }
        .field-login .ant-input::placeholder {
          color: #9aa39d;
        }
        .field-login__submit.ant-btn {
          height: 52px;
          border-radius: 12px;
          font-weight: 700;
          font-size: 16px;
          background: #fff;
          border-color: #fff;
          color: #0f4a26;
          box-shadow: 0 8px 20px rgba(0, 0, 0, 0.18);
        }
        .field-login__submit.ant-btn:hover,
        .field-login__submit.ant-btn:focus {
          background: #f1f7f3 !important;
          border-color: #f1f7f3 !important;
          color: #0f4a26 !important;
        }
      `}</style>

      <div className="field-login__panel">
        <div style={{ textAlign: 'center', marginBottom: 32 }}>
          <div
            style={{
              width: 100,
              height: 100,
              margin: '0 auto 16px',
              borderRadius: '50%',
              background: '#fff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 10,
              boxShadow: '0 10px 28px rgba(0,0,0,0.26)',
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
          <Typography.Text
            style={{ color: 'rgba(255,255,255,0.8)', fontSize: 14, letterSpacing: '0.04em' }}
          >
            Field Executive
          </Typography.Text>
        </div>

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
              onFocus={keepVisible}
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
              onFocus={keepVisible}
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
            loading={submitting}
            className="field-login__submit"
            style={{ marginTop: 8 }}
          >
            Sign in
          </Button>
        </Form>

        <Typography.Paragraph
          style={{
            color: 'rgba(255,255,255,0.62)',
            fontSize: 12,
            textAlign: 'center',
            marginTop: 24,
            marginBottom: 0,
          }}
        >
          Managers and office staff sign in at the main panel instead.
        </Typography.Paragraph>
      </div>
    </div>
  );
}
