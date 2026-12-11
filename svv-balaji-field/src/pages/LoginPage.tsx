import {
  ArrowRightOutlined,
  CloudSyncOutlined,
  EnvironmentOutlined,
  LockOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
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
 *  - High-contrast white sheet over a rich emerald hero header keeps inputs
 *    legible outdoors in bright sunlight while matching the app's Slate &
 *    Emerald theme.
 *  - Focusing a field scrolls it into view after the mobile keyboard animates
 *    in; generous bottom safe-area padding keeps the submit button reachable on
 *    both Android and iOS.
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
      await login(values.email.trim(), values.password);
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
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          background:
            radial-gradient(circle at 18% 12%, rgba(16, 185, 129, 0.28), transparent 48%),
            radial-gradient(circle at 86% 24%, rgba(52, 211, 153, 0.16), transparent 42%),
            linear-gradient(165deg, #064e3b 0%, #065f46 42%, #047857 100%);
          position: relative;
          overflow-x: hidden;
        }
        .field-login__bg-grid {
          position: absolute;
          inset: 0;
          background-image: radial-gradient(rgba(255, 255, 255, 0.08) 1px, transparent 1px);
          background-size: 22px 22px;
          mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 0.55), transparent 65%);
          -webkit-mask-image: linear-gradient(to bottom, rgba(0, 0, 0, 0.55), transparent 65%);
          pointer-events: none;
        }
        .field-login__shell {
          position: relative;
          z-index: 1;
          width: 100%;
          max-width: 440px;
          min-height: 100dvh;
          display: flex;
          flex-direction: column;
        }
        .field-login__hero {
          padding: calc(32px + env(safe-area-inset-top)) 24px 28px;
          text-align: center;
          color: #ffffff;
          flex-shrink: 0;
        }
        .field-login__logo-ring {
          width: 84px;
          height: 84px;
          margin: 0 auto 14px;
          border-radius: 50%;
          background: #ffffff;
          padding: 8px;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow:
            0 12px 30px rgba(2, 44, 34, 0.36),
            0 0 0 5px rgba(255, 255, 255, 0.16);
        }
        .field-login__badge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          margin-top: 8px;
          padding: 4px 12px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.14);
          border: 1px solid rgba(255, 255, 255, 0.22);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          color: #ecfdf5;
          font-size: 12px;
          font-weight: 600;
          letter-spacing: 0.04em;
          text-transform: uppercase;
        }
        .field-login__sheet {
          flex: 1 1 auto;
          background: #ffffff;
          border-radius: 28px 28px 0 0;
          padding: 28px 24px calc(32px + env(safe-area-inset-bottom));
          box-shadow: 0 -12px 36px rgba(2, 44, 34, 0.22);
          display: flex;
          flex-direction: column;
        }
        .field-login__sheet-header {
          margin-bottom: 22px;
        }
        .field-login .ant-form-item {
          margin-bottom: 18px;
        }
        .field-login .ant-form-item-label > label {
          color: #334155;
          font-weight: 600;
          font-size: 13px;
        }
        .field-login .ant-input-affix-wrapper {
          border-radius: 12px;
          border: 1.5px solid #e2e8f0;
          background: #f8fafc;
          padding: 10px 14px;
          transition: all 0.2s ease;
        }
        .field-login .ant-input-affix-wrapper .ant-input {
          background: transparent;
          color: #0f172a;
          font-weight: 500;
        }
        .field-login .ant-input-affix-wrapper .ant-input-prefix {
          color: #64748b;
          margin-inline-end: 10px;
          font-size: 16px;
        }
        .field-login .ant-input-affix-wrapper:hover {
          border-color: #cbd5e1;
          background: #ffffff;
        }
        .field-login .ant-input-affix-wrapper-focused,
        .field-login .ant-input-affix-wrapper:focus-within {
          background: #ffffff;
          border-color: #059669;
          box-shadow: 0 0 0 3.5px rgba(5, 150, 105, 0.14);
        }
        .field-login .ant-input-affix-wrapper-focused .ant-input-prefix,
        .field-login .ant-input-affix-wrapper:focus-within .ant-input-prefix {
          color: #059669;
        }
        .field-login .ant-input::placeholder {
          color: #94a3b8;
          font-weight: 400;
        }
        .field-login__submit.ant-btn {
          height: 50px;
          border-radius: 12px;
          font-weight: 600;
          font-size: 15px;
          border: none;
          background: linear-gradient(135deg, #059669 0%, #047857 100%);
          color: #ffffff;
          box-shadow: 0 8px 20px rgba(5, 150, 105, 0.28);
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          transition: transform 0.15s ease, box-shadow 0.2s ease;
        }
        .field-login__submit.ant-btn:hover,
        .field-login__submit.ant-btn:focus {
          background: linear-gradient(135deg, #10b981 0%, #059669 100%) !important;
          color: #ffffff !important;
          box-shadow: 0 10px 24px rgba(5, 150, 105, 0.34);
        }
        .field-login__submit.ant-btn:active {
          transform: translateY(1px);
        }
        .field-login__trust {
          margin-top: 22px;
          padding: 10px 12px;
          border-radius: 12px;
          background: #f0fdf4;
          border: 1px solid #dcfce7;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          font-size: 12px;
          color: #166534;
          font-weight: 500;
        }
        .field-login__trust-item {
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }
        .field-login__footer {
          margin-top: auto;
          padding-top: 24px;
          text-align: center;
          border-top: 1px solid #f1f5f9;
        }
        @media (min-width: 520px) {
          .field-login {
            padding: 32px 20px;
          }
          .field-login__shell {
            min-height: auto;
          }
          .field-login__hero {
            padding: 8px 16px 24px;
          }
          .field-login__sheet {
            flex: 0 0 auto;
            border-radius: 24px;
            padding: 32px 28px 28px;
            box-shadow:
              0 24px 48px rgba(2, 44, 34, 0.28),
              0 0 0 1px rgba(255, 255, 255, 0.12);
          }
          .field-login__footer {
            margin-top: 24px;
            padding-top: 18px;
          }
        }
      `}</style>

      <div className="field-login__bg-grid" aria-hidden="true" />

      <div className="field-login__shell">
        <header className="field-login__hero">
          <div className="field-login__logo-ring">
            <img
              src={`${import.meta.env.BASE_URL}svv-balaji.png`}
              alt="SVV Balaji"
              style={{ width: '100%', height: '100%', objectFit: 'contain' }}
            />
          </div>

          <Typography.Title
            level={2}
            style={{
              color: '#ffffff',
              margin: 0,
              fontWeight: 700,
              fontSize: 26,
              letterSpacing: '-0.02em',
              lineHeight: 1.2,
            }}
          >
            SVV Balaji
          </Typography.Title>

          <div className="field-login__badge">
            <EnvironmentOutlined style={{ fontSize: 12 }} />
            <span>Field Executive</span>
          </div>

          <Typography.Text
            style={{
              display: 'block',
              color: 'rgba(236, 253, 245, 0.82)',
              fontSize: 13,
              marginTop: 8,
            }}
          >
            Farm sourcing, field visits &amp; grower advisory
          </Typography.Text>
        </header>

        <main className="field-login__sheet">
          <div className="field-login__sheet-header">
            <Typography.Title
              level={4}
              style={{
                margin: 0,
                color: '#0f172a',
                fontWeight: 700,
                letterSpacing: '-0.015em',
              }}
            >
              Sign in to your account
            </Typography.Title>
            <Typography.Text style={{ color: '#64748b', fontSize: 13 }}>
              Enter your assigned SVV Balaji credentials to continue.
            </Typography.Text>
          </div>

          <Form layout="vertical" onFinish={onFinish} requiredMark={false} size="large">
            <Form.Item
              name="email"
              label="Email address"
              rules={[{ required: true, message: 'Enter your email' }]}
            >
              <Input
                type="email"
                inputMode="email"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                prefix={<MailOutlined />}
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
                prefix={<LockOutlined />}
                placeholder="Enter your password"
                onFocus={keepVisible}
              />
            </Form.Item>

            {error ? (
              <Form.Item style={{ marginBottom: 16 }}>
                <Alert
                  type="error"
                  showIcon
                  message={error}
                  style={{ borderRadius: 12 }}
                />
              </Form.Item>
            ) : null}

            <Button
              type="primary"
              htmlType="submit"
              block
              loading={submitting}
              className="field-login__submit"
              style={{ marginTop: 4 }}
            >
              <span>Sign in</span>
              {!submitting ? <ArrowRightOutlined style={{ fontSize: 14 }} /> : null}
            </Button>
          </Form>

          <div className="field-login__trust">
            <span className="field-login__trust-item">
              <CloudSyncOutlined style={{ fontSize: 14, color: '#059669' }} />
              <span>Offline-ready sync</span>
            </span>
            <span className="field-login__trust-item">
              <SafetyCertificateOutlined style={{ fontSize: 14, color: '#059669' }} />
              <span>Encrypted session</span>
            </span>
          </div>

          <div className="field-login__footer">
            <Typography.Text style={{ color: '#64748b', fontSize: 12 }}>
              Managers and office staff sign in at the main admin panel instead.
            </Typography.Text>
          </div>
        </main>
      </div>
    </div>
  );
}
