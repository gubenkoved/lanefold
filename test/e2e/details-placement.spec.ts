import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { fixtureDir, harnessUrl } from './paths';
import { git, graphRow } from './support';

function smallRepo(): string {
  const repo = fixtureDir('details-placement');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch=main');
  for (const n of [1, 2, 3]) {
    writeFileSync(join(repo, `file-${n}.txt`), `${n}\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', `Commit ${n}`);
  }
  return repo;
}

test('the details pane goes below the graph in a wide view when asked, and back beside it', async ({
  page,
}) => {
  // Wide enough for the pane beside the graph, and the branches pane too, and tall.
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(harnessUrl({ repo: smallRepo() }));
  await graphRow(page, 'Commit 2').click();
  const details = page.getByRole('complementary', { name: 'Commit details' });
  const graph = page.getByRole('tabpanel').getByRole('grid').first();
  await expect(details).toBeVisible();

  const beside = async () => {
    const [d, g] = [await details.boundingBox(), await graph.boundingBox()];
    return d!.x >= g!.x + g!.width - 1;
  };
  const below = async () => {
    const [d, g] = [await details.boundingBox(), await graph.boundingBox()];
    return d!.y >= g!.y + g!.height - 1;
  };
  expect(await beside()).toBe(true);

  await page.getByRole('button', { name: /Hide details/ }).click({ button: 'right' });
  await page.getByRole('menuitemcheckbox', { name: /Below the graph/ }).click();
  await expect.poll(below).toBe(true);
  // The branches pane stays, beside the graph.
  await expect(page.getByRole('complementary', { name: 'Branches' })).toBeVisible();
  // The pane can take most of a tall view.
  const splitter = page.getByRole('separator', { name: 'Resize details' });
  expect(Number(await splitter.getAttribute('aria-valuemax'))).toBeGreaterThan(640);
  await page.screenshot({ path: process.env.LANEFOLD_SHOT_BELOW ?? 'test-results/details-below.png' });

  await page.getByRole('button', { name: 'View options' }).click();
  await page.getByRole('menuitemcheckbox', { name: /Beside the graph/ }).click();
  await expect.poll(beside).toBe(true);
  await page.screenshot({ path: process.env.LANEFOLD_SHOT_BESIDE ?? 'test-results/details-beside.png' });
});
