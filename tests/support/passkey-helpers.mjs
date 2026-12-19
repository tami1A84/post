// パスキーの e2e で共通の手順。Chromium の仮想の認証器（CDP の WebAuthn）で、Face ID の代わりに確認する
export function trackErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

export async function useAuthenticator(context, page, { hasPrf = true } = {}) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf,
    },
  });
  return cdp;
}

export const keyInfoOf = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('nosskey_keyinfo') ?? 'null'));

// 新しい端末の見立て：この端末に残っている鍵の情報と登録簿を消す（パスキーは残る）
export async function forgetThisDevice(page) {
  await page.evaluate(() => {
    localStorage.removeItem('nosskey_keyinfo');
    localStorage.removeItem('nosskey_accounts');
  });
}
