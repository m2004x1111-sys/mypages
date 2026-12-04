import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';

// Run after a production build, against `pnpm preview`.
const baseURL = process.env.BASE_URL ?? 'http://127.0.0.1:4321';
const origin = new URL(baseURL).origin;
const output = '.acceptance/images';
await mkdir(output, { recursive: true });
const browser = await chromium.launch(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {});
const report = [];
const absolute = (url) => new URL(url, baseURL).href;
const candidates = (srcset) => srcset.split(',').map((candidate) => absolute(candidate.trim().split(/\s+/)[0]));

try {
  for (const viewport of [
    { width: 1280, height: 900, deviceScaleFactor: 1 },
    { width: 390, height: 844, deviceScaleFactor: 2 },
  ]) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.deviceScaleFactor,
    });
    try {
      // Keep the checks independent of music, analytics, and other external services.
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const imageRequests = new Set();
      page.on('request', (request) => {
        if (request.resourceType() === 'image') imageRequests.add(request.url());
      });
      const loaded = async (locator) => {
        await locator.scrollIntoViewIfNeeded();
        await expect.poll(() => locator.evaluate((image) => image.complete && image.naturalWidth > 0)).toBe(true);
      };
      const renderedImages = (selector) =>
        page.locator(selector).evaluateAll((images) =>
          images.map((image) => ({
            src: image.currentSrc,
            width: image.getBoundingClientRect().width,
            height: image.getBoundingClientRect().height,
            naturalWidth: image.naturalWidth,
            fit: getComputedStyle(image).objectFit,
          })),
        );

      await page.goto(baseURL, { waitUntil: 'load' });
      for (const image of await page.locator('.portal-picture img').all()) await loaded(image);
      const portals = await renderedImages('.portal-picture img');
      assert.equal(portals.length, 3);
      for (const image of portals) {
        assert.ok(new URL(image.src).pathname.startsWith('/_astro/'), 'home portal still downloads an original');
        assert.equal(image.fit, 'cover', 'picture wrapper broke the portal crop');
        assert.ok(image.width > 0 && image.height >= 100, 'portal image collapsed');
      }
      const portalHeights = await page
        .locator('.portal-picture')
        .evaluateAll((pictures) => pictures.map((picture) => picture.getBoundingClientRect().height));
      assert.ok(Math.max(...portalHeights) - Math.min(...portalHeights) < 2, 'intrinsic image sizes changed portal heights');
      assert.ok(
        [...imageRequests].every((url) => !new URL(url).pathname.startsWith('/img/travel/')),
        'home page requested an original travel image',
      );
      await page.locator('.home-collections').screenshot({ path: `${output}/home-${viewport.width}.png` });

      await page.goto(`${baseURL}/favorites`, { waitUntil: 'load' });
      const workImage = page.locator('.work-art img').first();
      await loaded(workImage);
      assert.equal(await workImage.evaluate((image) => getComputedStyle(image).objectFit), 'cover');
      assert.ok(new URL(await workImage.evaluate((image) => image.currentSrc)).pathname.startsWith('/_astro/'));
      await page.locator('.favorite-shelf').screenshot({ path: `${output}/favorites-${viewport.width}.png` });

      for (const path of ['/travel', '/gallery']) {
        await page.goto(`${baseURL}${path}`, { waitUntil: 'load' });
        const thumbnail = page.locator('[data-photo] img').first();
        await loaded(thumbnail);
        assert.match(await thumbnail.getAttribute('srcset'), /240w/);
        const width = await thumbnail.evaluate((image) => {
          const selected = image.srcset
            .split(',')
            .map((entry) => entry.trim().split(/\s+/))
            .find(([url]) => new URL(url, location.href).href === image.currentSrc);
          return Number.parseInt(selected?.[1] ?? '0', 10);
        });
        assert.ok(width > 0 && width <= 960, 'gallery has no optimized thumbnail');
        if (viewport.width === 390) assert.ok(width <= 480, 'phone downloaded an unnecessarily large thumbnail');
        await thumbnail.click();
        await expect(page.locator('.image-lightbox')).toBeVisible();
        await loaded(page.locator('[data-lightbox-image]'));
        if (path === '/travel') {
          const photoButtons = page.locator('[data-photo]');
          const start = 0;
          const previewCandidates = new Set(
            await photoButtons.evaluateAll(
              (buttons, first) =>
                buttons.slice(first + 1, first + 4).map((button) => new URL(button.dataset.image, location.href).href),
              start,
            ),
          );
          const previewRequests = new Set();
          page.on('request', (request) => {
            if (previewCandidates.has(request.url())) previewRequests.add(request.url());
          });
          const advance = page.locator('[data-next]');
          await advance.click();
          await advance.click();
          await advance.click();
          const expected = await photoButtons
            .nth(start + 3)
            .evaluate((button) => new URL(button.dataset.image, location.href).href);
          await expect.poll(() => page.locator('[data-lightbox-image]').evaluate((image) => image.currentSrc)).toBe(expected);
          assert.deepEqual([...previewRequests], [expected], 'rapid navigation should only request the final preview');
        }
        await page.locator('[data-close]').click();
      }

      await page.goto(`${baseURL}/cards`, { waitUntil: 'load' });
      const gallery = page.locator('[data-card-gallery]');
      await expect(gallery).toHaveAttribute('data-ready', 'true');
      const backs = await page.locator('[data-card-back]').evaluateAll((images) =>
        images.map((image) => ({
          src: image.getAttribute('src'),
          srcset: image.getAttribute('srcset'),
          deferredSrc: image.dataset.src,
          deferredSrcset: image.dataset.srcset,
        })),
      );
      assert.ok(backs.length > 0);
      for (const back of backs) {
        assert.equal(back.src, null);
        assert.equal(back.srcset, null);
        for (const url of [absolute(back.deferredSrc), ...candidates(back.deferredSrcset)]) {
          assert.ok(!imageRequests.has(url), 'hidden second card downloaded before interaction');
        }
      }
      const card = page.locator('[data-card-item]').first();
      const button = card.locator('[data-card-toggle]');
      await loaded(card.locator('[data-card-front]'));
      const firstBackURLs = new Set([absolute(backs[0].deferredSrc), ...candidates(backs[0].deferredSrcset)]);
      let release;
      let requested;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const started = new Promise((resolve) => {
        requested = resolve;
      });
      await page.route(
        (url) => firstBackURLs.has(url.href),
        async (route) => {
          requested();
          await gate;
          await route.continue();
        },
      );
      try {
        await button.click();
        await Promise.race([
          started,
          new Promise((_, reject) => {
            const timeout = setTimeout(() => reject(new Error('second card was never requested')), 10000);
            timeout.unref();
          }),
        ]);
        await expect(button).toHaveAttribute('aria-busy', 'true');
        await expect(card).toHaveAttribute('data-face', 'front');
        assert.equal(await card.locator('[data-card-flash]').evaluate((flash) => getComputedStyle(flash).opacity), '0');
      } finally {
        release();
      }
      await expect(card).toHaveAttribute('data-face', 'back');
      await expect(button).not.toHaveAttribute('aria-busy');
      assert.ok(firstBackURLs.has(await card.locator('[data-card-back]').evaluate((image) => image.currentSrc)));
      await button.click();
      await expect(card).toHaveAttribute('data-face', 'front');
      await expect(button).not.toHaveAttribute('aria-busy');
      await card.locator('[data-card-zoom]').click();
      await expect(page.locator('[data-card-dialog]')).toBeVisible();
      await loaded(page.locator('[data-card-preview]'));
      await page.locator('[data-card-lightbox-toggle]').click();
      await expect(card).toHaveAttribute('data-face', 'back');
      await expect(button).not.toHaveAttribute('aria-busy');
      await loaded(page.locator('[data-card-preview]'));
      await page.locator('[data-card-close]').click();
      await gallery.screenshot({ path: `${output}/cards-${viewport.width}.png` });
      report.push({ viewport, portals, checks: 'optimized images, mobile selection, deferred flip, lightboxes' });
      console.log(`PASS image loading and card interactions at ${viewport.width}px / DPR ${viewport.deviceScaleFactor}`);
    } finally {
      await context.close();
    }
  }
  await writeFile(`${output}/report.json`, `${JSON.stringify(report, null, 2)}\n`);
} finally {
  await browser.close();
}
