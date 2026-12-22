import { expect, test, type Page } from '@playwright/test';
import { harnessUrl } from './paths';
import { signedDemo } from './signing';
import { git, graphRow } from './support';

test.use({ viewport: { width: 1440, height: 800 } });

const details = (page: Page) => page.getByRole('complementary', { name: 'Commit details' });

/** Selects a commit: again if the click landed on a row that took its place while rows came in. */
async function select(page: Page, subject: string): Promise<void> {
  await expect(async () => {
    await graphRow(page, subject).click();
    await expect(details(page).getByRole('heading', { name: subject, exact: true })).toBeVisible({
      timeout: 2000,
    });
  }).toPass();
}

test('a signed commit’s details say what its signature is worth, once it is checked', async ({ page }) => {
  const demo = signedDemo();
  test.skip(!demo, 'no SSH key can be made here to sign with (ssh-keygen, git 2.34)');
  const { repo, allowSigner } = demo!;
  // Whether signatures can be checked at all is set up per user: this test starts where they cannot.
  test.skip(
    git(repo, 'config', '--get', '--default', '', 'gpg.ssh.allowedSignersFile') !== '',
    'an allowed signers file is set up for this user',
  );
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();

  // No allowed signers file: the reason is there, where “signed” was, and nothing is reported as failed.
  await select(page, 'Sign the release notes');
  await expect(details(page)).toContainText(
    'Signed, but it cannot be checked: no allowed signers file is set up for SSH signatures (gpg.ssh.allowedSignersFile)',
  );
  await expect(page.getByRole('status')).not.toContainText(/./);

  // Set up meanwhile (the repository's settings changed): it is checked again, and good.
  allowSigner('releases@aurora.dev');
  const line = details(page).getByText('Signed by releases@aurora.dev', { exact: true });
  await expect(line).toBeVisible();
  await expect(line.locator('..')).toHaveAttribute('data-tone', 'good');
  await expect(line.locator('..')).toHaveAttribute(
    'title',
    /^The signature is good\. Key SHA256:\S+ is trusted here\.$/,
  );

  // The same signature on a commit it was not made for.
  await select(page, 'Rewrite the notes after signing');
  const bad = details(page).getByText('Bad signature: the commit does not match it', { exact: true });
  await expect(bad).toBeVisible();
  await expect(bad.locator('..')).toHaveAttribute('data-tone', 'problem');

  // A commit that is not signed says nothing of signatures.
  await select(page, 'Add dark mode toggle');
  await expect(details(page).getByRole('heading', { name: 'Add dark mode toggle' })).toBeVisible();
  await expect(details(page)).not.toContainText(/Signed|signature/i);
});

test('a key the allowed signers file does not name is not trusted', async ({ page }) => {
  const demo = signedDemo();
  test.skip(!demo, 'no SSH key can be made here to sign with (ssh-keygen, git 2.34)');
  const { repo, allowSigner } = demo!;
  allowSigner('someone@else.example', { otherKey: true });
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();
  await select(page, 'Sign the release notes');
  const line = details(page).getByText('Signed, with a key that is not trusted here', { exact: true });
  await expect(line).toBeVisible();
  await expect(line.locator('..')).toHaveAttribute('data-tone', 'warning');
  await expect(line.locator('..')).toHaveAttribute(
    'title',
    /^The signature is good, but the allowed signers file does not name its key \(SHA256:\S+\)\.$/,
  );
});

test('a signed tag’s signature is checked where the tag’s details show', async ({ page }) => {
  const demo = signedDemo();
  test.skip(!demo, 'no SSH key can be made here to sign with (ssh-keygen, git 2.34)');
  const { repo, allowSigner } = demo!;
  allowSigner('releases@aurora.dev');
  git(repo, 'tag', '-s', '-m', 'Aurora 2.0, signed', 'v2.0.0', 'v1.0.0^{commit}');
  await page.goto(harnessUrl({ repo }));
  await expect(graphRow(page, 'Add dark mode toggle')).toBeVisible();

  const card = page.getByRole('tooltip');
  // Rows that still come in redraw the pill under a pointer at rest, and its card with it: the
  // pointer goes there again then.
  await expect(async () => {
    await page.mouse.move(0, 0);
    await graphRow(page, 'Polish dashboard layout').getByText('v2.0.0', { exact: true }).hover();
    await expect(card).toContainText('Aurora 2.0, signed', { timeout: 3000 });
  }).toPass();
  await expect(card).toContainText('Signed by releases@aurora.dev');
  // Its message, without the signature's own lines.
  await expect(card).not.toContainText('BEGIN SSH SIGNATURE');

  await select(page, 'Polish dashboard layout');
  await details(page).getByRole('button', { name: 'Details', exact: true }).click();
  const tags = details(page).getByRole('list', { name: 'Tags at this commit' });
  await expect(tags.getByRole('listitem').filter({ hasText: 'v2.0.0' })).toContainText(
    'Signed by releases@aurora.dev',
  );
  // The unsigned tag there says nothing of signatures.
  await expect(tags.getByRole('listitem').filter({ hasText: 'v1.0.0' })).not.toContainText(/Signed/);
});
