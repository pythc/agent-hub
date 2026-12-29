import { useEffect, useRef, useState } from 'react';
import { command, WorkspaceRequestError } from '../../live/api';
import { useSettingsAction } from './settings-data';

type Login = { attempt: string; account: string; url: string; expiresIn: number };
type Attempt = Login & { deadline: number; opened: boolean };
type Status = {
  status: 'pending' | 'exchanging' | 'completed' | 'failed';
  account: string; stage?: string; httpStatus?: number; error?: string;
};

function signInError(result: Status) {
  const stages: Record<string, string> = {
    callback: '接收授权回调', exchange: '交换授权码', identity: '读取身份信息', metadata: '获取身份配置',
    keys: '获取验证公钥', verify: '验证身份', save: '保存订阅凭据',
  };
  const causes: Record<string, string> = {
    'Sign-in expired': '授权已过期，请重新登录', authorization_declined: '授权未获同意，请重新登录',
    connection_timeout: '网络超时，请在网络连接中检查代理', connection_network_failed: '网络连接失败，请检查代理',
    scope_missing: '此账号未授予模型调用权限',
  };
  return (stages[result.stage ?? ''] ?? '授权') + '失败' +
    (result.httpStatus ? '（HTTP ' + result.httpStatus + '）' : '，' + (causes[result.error ?? ''] ?? '请重新发起登录'));
}

const cancelAttempt = (attempt: string) => command<{ cancelled: boolean }>('/subscription/cancel', { attempt });

export function useSubscriptionLogin(signedIn: (account: string) => void) {
  const [attempt, setAttempt] = useState<Attempt>();
  const [exchanging, setExchanging] = useState(false);
  const [error, setError] = useState('');
  const action = useSettingsAction();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const start = (account?: string) => {
    if (attempt || action.busy) return;
    // Open synchronously in the click gesture. A blocked popup still gets a normal link.
    let tab: Window | null = null;
    try {
      tab = window.open('about:blank', '_blank');
      if (tab) tab.opener = null;
    } catch { tab?.close(); tab = null; }
    setError('');
    setExchanging(false);
    void action.run(async () => {
      try {
        const next = await command<Login>('/subscription/login', account ? { account } : {});
        if (!mounted.current) {
          tab?.close();
          await cancelAttempt(next.attempt);
          return;
        }
        const url = new URL(next.url);
        if (url.origin !== 'https://auth.openai.com') throw new Error('未收到 ChatGPT 官方登录地址');
        let opened = false;
        if (tab && !tab.closed) {
          try { tab.location.replace(url.href); opened = true; }
          catch { tab.close(); }
        }
        setAttempt({ ...next, url: url.href, opened, deadline: Date.now() + next.expiresIn * 1000 });
      } catch (cause) {
        tab?.close();
        throw cause;
      }
    });
  };

  useEffect(() => {
    if (!attempt) return;
    let stopped = false, checking = false, timer: number | undefined;
    const finish = (message: string) => {
      setAttempt(undefined);
      setError(message);
    };
    const poll = async () => {
      if (stopped || checking) return;
      window.clearTimeout(timer);
      checking = true;
      try {
        const result = await command<Status>('/subscription/status', { attempt: attempt.attempt });
        if (stopped) return;
        if (result.status === 'failed') return finish(result.error === 'Sign-in cancelled' ? '' : signInError(result));
        if (result.status === 'completed') {
          if (result.account !== attempt.account) return finish('登录信息不匹配，请重新登录。');
          signedIn(result.account);
          return finish('');
        }
        setExchanging(result.status === 'exchanging');
      } catch (cause) {
        if (stopped) return;
        if (cause instanceof WorkspaceRequestError && cause.status === 400) return finish('登录已失效，请重新登录。');
      } finally {
        checking = false;
      }
      if (Date.now() >= attempt.deadline) return finish('授权已过期，请重新登录。');
      timer = window.setTimeout(poll, document.hidden ? 5000 : 1500);
    };
    void poll();
    window.addEventListener('focus', poll);
    document.addEventListener('visibilitychange', poll);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [attempt, signedIn]);

  const cancel = () => void action.run(async () => {
    if (attempt && (await cancelAttempt(attempt.attempt)).cancelled) {
      setAttempt(undefined);
      setError('');
    }
  });
  return { start, cancel, attempt, exchanging, busy: action.busy, error: action.error || error };
}
