export function fixture() {
  const category = {
    id: 'custom-category',
    revision: 1,
    names: { 'zh-CN': '自定义试卷', 'en-US': 'Custom papers' },
    enabled: true,
    order: 1,
    group_by: 'edition',
    fields: [
      {
        key: 'edition',
        names: { 'zh-CN': '自定义年份', 'en-US': 'Custom year' },
        kind: 'integer',
        required: false,
        filterable: true,
        groupable: true,
        min: 1900,
        max: 2100,
      },
    ],
  };
  const file = {
    version_id: 'media-version',
    filename: 'original-notes.txt',
    content_type: 'text/plain',
    size: 5,
    sha256: 'a'.repeat(64),
  };
  const metadata = {
    title: 'Fixture notes',
    description: 'Persistent course resource',
    tags: [],
    category_id: category.id,
    category_revision: 1,
    attributes: { edition: { number: 2025 } },
    associations: { school_id: 'school', course_id: 'course' },
    access: 'public',
    origin: { kind: 'unknown' },
  };
  const version = {
    id: 'version',
    number: 1,
    metadata,
    category,
    file,
    state: 'published',
    created_at: '2029-01-01T00:00:00Z',
  };
  const resource = {
    id: 'resource',
    revision: 2,
    state: 'published',
    current: version,
    download_allowed: true,
    access_reason: 'allowed',
    owned: true,
  };
  const media = {
    id: 'media-version',
    file_id: 'file',
    number: 1,
    revision: 1,
    upload_id: 'upload',
    filename: file.filename,
    content_type: 'text/plain',
    size: 5,
    sha256: 'a'.repeat(64),
    state: 'created',
    approved: false,
    upload_expires_at: '2030-01-01T00:00:00Z',
    retain_until: '2030-01-02T00:00:00Z',
    uploaded_bytes: 0,
    cleanup_complete: false,
    error_code: '',
  };
  const capabilities = {
    terms: {
      document_id: 'upload-license',
      version: 'v1',
      digest: 'a'.repeat(64),
      url: 'https://stuhelper.com/legal/upload-license/versions/v1',
    },
    allowed_types: ['text/plain'],
    max_file_size: 1000000,
    max_package_bytes: 1000000,
    max_package_files: 100,
    purchase_available: false,
    upload_profiles: [
      { school_id: 'school', access: 'public', purpose: 'custom-profile' },
    ],
  };
  const receipt = {
    id: 'receipt',
    resource_id: 'resource',
    resource_title: 'Fixture notes',
    kind: 'withdrawal',
    state: 'submitted',
    can_appeal: false,
    created_at: '2029-01-01T00:00:00Z',
  };
  const task = {
    id: 'task',
    school_id: 'school',
    content_kind: 'resource',
    submission: {
      object_id: 'resource:version',
      kind: 'review',
      reason: 'content_review',
      evidence: [],
    },
    object_revision: 2,
    revision: 1,
    state: 'waiting',
    created_at: '2029-01-01T00:00:00Z',
    updated_at: '2029-01-01T00:00:00Z',
  };
  return {
    category,
    file,
    metadata,
    version,
    resource,
    media,
    uploads: new Map(),
    capabilities,
    receipt,
    task,
    calls: [],
    lose: false,
    // The latest receipt read no longer allows an appeal.
    appealClosed: false,
    // A promise the next write waits for before it is answered (a response that arrives late).
    hold: undefined,
    // Receipts created by requests in this test, listed after the original one.
    received: [],
    reject: false,
    grants: [],
    directory: {
      id: 'folder',
      revision: 1,
      school_id: 'school',
      course_id: 'course',
      parent_id: '',
      names: { 'zh-CN': '资料目录', 'en-US': 'Resource folder' },
      enabled: true,
    },
  };
}
export async function routes(page, s) {
  await page.route('**/api/v1/favorites/items?kind=resource&*', route => route.fulfill({ json: { items: [], next: '' } }));
  await page.route('**/api/v1/catalog/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/v1/catalog/objects/lookup') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      return route.fulfill({
        json: {
          items: ids.map((id) => ({
            id,
            kind: 'course',
            school_id: 'school',
            name: id === 'course' ? 'Fixture course' : `Course ${id}`,
            aliases: [],
            credits: 0,
            revision: 1,
            updated_at: '2029-01-01T00:00:00Z',
          })),
          missing_ids: [],
        },
      });
    }
    if (url.pathname === '/api/v1/catalog/directory') {
      const object = { id: 'course', kind: 'course', school_id: 'school', name: 'Fixture course', code: 'C101', aliases: [], credits: 2, revision: 1, updated_at: '2029-01-01T00:00:00Z' };
      const row = { object, departments: [], categories: [], review_count: 0, recommendation: 'unrated', heat: 0, dimensions: Array.from({ length: 5 }, () => ({ level: 0, samples: 0, courses: 0 })) };
      return route.fulfill({ json: { items: [row], next: '', total: 1, facet_total: 1, nature_facets: [], category_facets: [], department_facets: [], generated_at: '2029-01-01T00:00:00Z' } });
    }
    const kind = url.searchParams.get('kind');
    const id =
      kind === 'school'
        ? 'school'
        : kind === 'course'
          ? 'course'
          : kind === 'term'
            ? 'term'
            : kind === 'term_course'
              ? 'offering'
              : 'teacher';
    return route.fulfill({
      json: {
        items: [
          {
            id,
            kind,
            school_id: 'school',
            name: kind === 'school' ? 'Fixture School' : 'Fixture ' + kind,
            aliases: [],
            credits: 0,
            revision: 1,
            updated_at: '2029-01-01T00:00:00Z',
          },
        ],
        next: '',
      },
    });
  });
  await page.route('**/api/v1/media/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    s.calls.push({
      path: url.pathname,
      method: req.method(),
      key: req.headers()['idempotency-key'],
      body: req.method() === 'POST' ? req.postDataJSON() : null,
    });
    if (url.pathname.endsWith('/intake')) return route.fulfill({ json: s.intake ?? {mode: 'bhpan'} });
    if (s.capabilities.max_resource_files) {
      if (req.method() === 'POST') {
        const { filename, content_type, size, sha256 } = req.postDataJSON();
        const n = s.uploads.size + 1;
        const created = { ...s.media, id: `media-${n}`, file_id: `file-${n}`, upload_id: `upload-${n}`, filename, content_type, size, sha256 };
        s.uploads.set(created.upload_id, created);
        return route.fulfill({ json: created });
      }
      const item = s.uploads.get(url.pathname.split('/')[5]);
      if (!item) return route.fulfill({ status: 404, json: { code: 'media_not_found' } });
      if (req.method() === 'DELETE') {
        item.state = 'cancelled';
        return route.fulfill({ json: item });
      }
      if (req.method() === 'PUT') {
        if (s.uncertainFile === item.filename) {
          item.state = 'verifying';
          return route.fulfill({ status: 503, json: { code: 'media_upload_result_unconfirmed' } });
        }
        item.state = 'awaiting_approval';
        return route.fulfill({ json: item });
      }
      return route.fulfill({ json: { ...item, healthy: 1, desired: 3, storage_state: 'pending' } });
    }
    if (req.method() === 'POST') return route.fulfill({ json: s.media });
    if (req.method() === 'DELETE') {
      s.media.state = 'cancelled';
      return route.fulfill({ json: s.media });
    }
    if (req.method() === 'PUT') {
      s.media.state = 'awaiting_approval';
      return route.fulfill({ json: s.media });
    }
    return route.fulfill({
      json: { ...s.media, healthy: 1, desired: 3, storage_state: 'pending' },
    });
  });
  await page.route('**/api/v1/resources**', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      path = url.pathname.replace('/api/v1/resources', '');
    const mutation = ['POST', 'PUT'].includes(req.method());
    const body = mutation ? req.postDataJSON() : undefined;
    s.calls.push({
      path,
      method: req.method(),
      body,
      key: req.headers()['idempotency-key'],
      query: Object.fromEntries(url.searchParams),
    });
    if (s.reject)
      return route.fulfill({
        status: 403,
        json: { code: 'resources_permission_denied' },
      });
    if (mutation && s.lose) {
      s.lose = false;
      return route.abort();
    }
    if (mutation && s.hold) {
      const hold = s.hold;
      s.hold = undefined;
      await hold;
    }
    if (path === '/capabilities')
      return route.fulfill({ json: s.capabilities });
    if (path === '/categories')
      return route.fulfill({ json: { items: [s.category], next_cursor: '' } });
    if (path.startsWith('/categories/')) {
      s.category = {
        id: path.split('/').at(-1),
        ...body,
        revision: body.revision + 1,
      };
      return route.fulfill({ json: s.category });
    }
    if (path === '/directories')
      return route.fulfill({
        json: {
          items: url.searchParams.get('parent_id') ? [] : [s.directory],
          next_cursor: '',
        },
      });
    if (path.startsWith('/directories/')) {
      s.directory = {
        id: path.split('/').at(-1),
        ...body,
        revision: body.revision + 1,
      };
      return route.fulfill({ json: s.directory });
    }
    if (path === '/requests')
      return route.fulfill({ json: { items: [s.receipt, ...s.received], next_cursor: '' } });
    if (path.startsWith('/requests/'))
      return route.fulfill({
        json: {
          ...s.receipt,
          state: 'applied',
          task_id: 'previous-task',
          can_appeal: !s.appealClosed,
          decision_reason: 'Processed decision',
        },
      });
    if (path.endsWith('/requests')) {
      const created = {
        ...s.receipt,
        id: `new-receipt-${s.received.length + 1}`,
        state: 'pending',
        kind: body.kind,
      };
      s.received.push(created);
      return route.fulfill({ json: created });
    }
    if (path.endsWith('/grants'))
      return route.fulfill({ json: { items: s.grants, next_cursor: '' } });
    if (path.includes('/grants/')) {
      const id = path.split('/').at(-1);
      const grant = {
        id,
        revision: body.revision + 1,
        subject_key: body.subject_key,
        revoked: body.revoked,
      };
      s.grants = [grant];
      return route.fulfill({ json: grant });
    }
    if (path.endsWith('/state')) {
      s.resource = {
        ...s.resource,
        state: body.state,
        revision: body.revision + 1,
      };
      return route.fulfill({ json: s.resource });
    }
    if (path === '/packages')
      return route.fulfill({
        json: {
          id: 'package',
          parts: [
            { number: 1, bytes: 5, files: [s.file] },
            {
              number: 2,
              bytes: 5,
              files: [
                { ...s.file, version_id: 'part-two', filename: 'second.txt' },
              ],
            },
          ],
          expires_at: '2030-01-01T00:00:00Z',
        },
      });
    if (path === '/me/references') {
      const ids = (url.searchParams.get('ids') ?? '').split(',').filter(Boolean);
      return route.fulfill({
        json: {
          items: ids.map((id) => ({ id, kind: 'course', name: id === 'course' ? 'Fixture course' : `Course ${id}` })),
          missing_ids: [],
        },
      });
    }
    if (
      path.includes('/parts/') ||
      path.endsWith('/download') ||
      path.endsWith('/preview') ||
      (path.startsWith('/review/') && path.endsWith('/file'))
    )
      return route.fulfill({
        body: 'hello',
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="original-notes.txt"',
        },
      });
    if (path.startsWith('/review/'))
      return route.fulfill({
        json: {
          ...s.resource,
          current: undefined,
          proposal: { ...s.version, state: 'pending' },
          download_allowed: false,
        },
      });
    if (path === '' && req.method() === 'POST') {
      s.resource = {
        id: 'new-resource',
        revision: 1,
        state: 'draft',
        proposal: {
          ...s.version,
          id: 'draft-version',
          metadata: body.metadata,
          state: 'draft',
          file: undefined,
        },
        download_allowed: false,
        access_reason: 'not_published',
        owned: true,
      };
      return route.fulfill({ json: s.resource });
    }
    if (path.endsWith('/files') && req.method() === 'PUT') {
      const previous = s.resource.proposal ?? s.resource.current;
      const existing = previous.files ?? (previous.file ? [previous.file] : []);
      const files = body.media_version_ids.map((id) => {
        const current = existing.find((file) => file.version_id === id);
        if (current) return current;
        const { filename, content_type, size, sha256 } = [...s.uploads.values()].find((item) => item.id === id);
        return { version_id: id, filename, content_type, size, sha256 };
      });
      const revision = s.resource.revision + 1;
      s.resource = {
        ...s.resource,
        revision,
        proposal: {
          ...previous,
          id: previous.state === 'draft' ? previous.id : `version-${revision}`,
          state: body.submit ? 'pending' : 'draft',
          file: files[0],
          files: files.length > 1 ? files : undefined,
        },
      };
      return route.fulfill({ json: s.resource });
    }
    if (path.endsWith('/file')) {
      s.resource = {
        ...s.resource,
        revision: s.resource.revision + 1,
        proposal: { ...s.resource.proposal, file: s.file },
      };
      return route.fulfill({ json: s.resource });
    }
    if (path.endsWith('/submit')) {
      s.resource = {
        ...s.resource,
        revision: s.resource.revision + 1,
        proposal: { ...s.resource.proposal, state: 'pending' },
      };
      return route.fulfill({ status: 202, json: s.resource });
    }
    if (path === '/items/resource/withdraw' && req.method() === 'POST') {
      if (body.revision !== s.resource.revision || s.resource.proposal?.state !== 'pending') {
        return route.fulfill({ status: 409, json: { code: 'resources_conflict' } });
      }
      const previous = s.resource.proposal;
      s.resource = {
        ...s.resource,
        revision: s.resource.revision + 1,
        proposal: { ...previous, id: 'withdrawn-draft', number: previous.number + 1, state: 'draft' },
      };
      return route.fulfill({ json: s.resource });
    }
    if (path === '/items/resource' && req.method() === 'DELETE') {
      if (s.refuseDelete || s.resource?.state !== 'draft' ||
          !['draft', 'rejected'].includes(s.resource.proposal?.state) ||
          url.searchParams.get('revision') !== String(s.resource.revision)) {
        return route.fulfill({ status: 409, json: { code: 'resources_conflict' } });
      }
      s.resource = undefined;
      return route.fulfill({ json: { id: 'resource', deleted: true } });
    }
    if (path.startsWith('/items/')) {
      if (!s.resource) return route.fulfill({ status: 404, json: { code: 'resources_not_found' } });
      if (req.method() === 'PUT')
        s.resource = {
          ...s.resource,
          revision: s.resource.revision + 1,
          proposal: { ...s.version, metadata: body.metadata, state: 'draft' },
        };
      return route.fulfill({ json: s.resource });
    }
    if (['', '/me', '/manage'].includes(path)) {
      const items = s.resource ? [s.resource] : [];
      return route.fulfill({ json: { items, next_cursor: '', total: items.length } });
    }
    return route.fulfill({
      status: 404,
      json: { code: 'resources_not_found' },
    });
  });
  await page.route('**/api/v1/moderation/**', async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      s.calls.push({
        path: url.pathname,
        method: 'POST',
        body,
        key: req.headers()['idempotency-key'],
      });
      if (s.lose) {
        s.lose = false;
        return route.abort();
      }
      s.task = {
        ...s.task,
        revision: s.task.revision + 1,
        state: 'decided',
        decision: body.decision,
      };
      return route.fulfill({ json: s.task });
    }
    if (url.pathname === '/api/v1/moderation/tasks/page')
      return route.fulfill({ json: { items: [s.task], next_cursor: '' } });
    if (url.pathname === '/api/v1/moderation/tasks')
      return route.fulfill({ json: [s.task] });
    return route.fulfill({
      json:
        s.task.state === 'decided' ? { ...s.task, state: 'applied' } : s.task,
    });
  });
}
