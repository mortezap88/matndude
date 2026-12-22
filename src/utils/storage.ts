export type ViewMode = "rendered" | "raw";

export interface NoteTab {
  id: string;
  title: string;
  content: string;
  customTitle?: boolean;
  scrollRendered: number;
  scrollRaw: number;
  updatedAt: number;
}

export interface PersistedWorkspace {
  tabs: NoteTab[];
  activeTabId: string;
  viewMode: ViewMode;
}

const STORAGE_KEY = "matn_workspace_v1";

const SAMPLE_PERSIAN_NOTE = `# فصل ۸: زیرسیستم‌های ارتباطی و جانبی (تصویر، شبکه، صدا، دوربین و حسگرها)

> **هدف این فصل:** در فصل هفتم گوشی را به مرحله‌ای رساندیم که روشن شود، شارژ بگیرد و سیستم‌عامل را بالا بیاورد. اما یک گوشی روشن بدون صفحه نمایش، بدون آنتن، بدون صدا یا بدون دوربین عملاً بی‌استفاده است. در این فصل یاد می‌گیرید چطور وقتی یک گوشی روشن است اما **یکی از قابلیت‌هایش** کار نمی‌کند، بدون سردرگمی به سراغ مدار همان زیرسیستم روی برد بروید و دقیقاً ریشه خطا را پیدا کنید.

## ۸-۱. زیرسیستم تصویر، نور و لمس (Display, Backlight & Touch)

1. در تعمیرات موبایل، «سیاه بودن صفحه» همیشه به یک معنی نیست؛ اولین وظیفه شما پیش از باز کردن گوشی یا دست زدن به برد، تفکیک دو موضوع کاملاً مستقل است: **آیا «تصویر» نداریم، یا «نور پس‌زمینه» نداریم؟**
2. **تست چراغ‌قوه (گام تشخیص فوری در ۱۰ ثانیه)**
  - در گوشی‌هایی که نمایشگر \`LCD\` دارند، اگر صفحه کاملاً سیاه به نظر می‌رسد ولی گوشی زنگ می‌خورد و ویبره دارد، در اتاق نسبتاً تاریک چراغ‌قوه یک گوشی دیگر را با زاویه مایل خیلی نزدیک به صفحه نمایش بگیرید و دقیق نگاه کنید:
- اگر شبح کمرنگ منو، ساعت یا لوگو را داخل صفحه دیدید، **نمایشگر و مسیر تصویر (\`MIPI\`) کاملاً سالم‌اند!** فقط مدار نور پس‌زمینه (Backlight) از کار افتاده است.
- اگر حتی در نور شدید هم هیچ شبحی دیده نمی‌شود (یا در نمایشگرهای \`OLED\` که اصلاً بک‌لایت مجزا ندارند)، مشکل در **تغذیه پنل تصویر، خطوط دیتای \`MIPI\` یا خودِ پنل نمایشگر** است.

### الف) معماری مدار تصویر و نور در نمایشگرهای \`LCD\`

در گوشی‌های مجهز به \`LCD\`، دو مدار مجزا به سوکت نمایشگر وارد می‌شوند:

1. **مدار تغذیه تصویر و لمس (Image & Touch Power):**
<span data-indent="1">برای زنده شدن کریستال مایع و کنترلر روی صفحه، معمولاً دو ولتاژ متقارن مثبت و منفی با کمک یک آی‌سی مبدل تصویر تولید می‌شود؛ (یادآوری مهم فصل ۵: این ولتاژهای \`±5V\` اغلب **شرطی** هستند؛ یعنی تنها وقتی پنل سالم وصل باشد و فرمان بدهد ظاهر می‌شوند، مگر در برخی مدل‌ها که لحظه‌ای هنگام بوت فعال می‌شوند).</span>
  - \`5V+\` تا \`5.5V+\` (\`VSP\` / \`AVDD\`)
  - \`5V-\` تا \`5.5V-\` (\`VSN\` / \`AVEE\`)
  - به همراه ولتاژ منطق \`1.8V\` (\`VDDIO\`).

### ب) مقایسه سریع خطوط تغذیه تصویر

| مسیر / ریل تغذیه | ولتاژ نامی | وظیفه اصلی | نشانه خرابی |
| --- | --- | --- | --- |
| \`VSP / AVDD\` | \`+5.5V\` | تغذیه مثبت درایور پنل | تصویر سیاه بدون شبح |
| \`VSN / AVEE\` | \`-5.5V\` | تغذیه منفی درایور پنل | تصویر راه‌راه یا کاملاً قطع |
| \`VDDIO\` | \`1.8V\` | تغذیه منطق و ارتباط دیجیتال | عدم شناسایی پنل هنگام بوت |
| \`LED+\` (بک‌لایت) | \`18V–26V\` | روشن کردن دیودهای نور پس‌زمینه | وجود شبح منو زیر نور چراغ‌قوه |`;

const SAMPLE_ENGLISH_NOTE = `# Chapter 4: Distributed Caching Strategies

> **Goal:** Understand how read-through, write-through, and write-behind caches trade consistency against latency across production systems.

## 1. Core Cache Access Patterns

Every cache sits between fast memory (\`RAM\`) and slower durable storage (\`SSD\` or primary database). Choosing the right pattern determines how stale reads behave under heavy traffic.

### a) Read-Through vs Cache-Aside

1. In **Cache-Aside**, the application queries Redis first; on a miss, it loads from PostgreSQL and populates the key with a TTL such as \`300s\`.
2. In **Read-Through**, the cache layer itself fetches from the backing store transparently on every miss.
  - Reduces duplicate loader logic across microservices.
  - Increases cold-start latency by one extra network hop (~1.2ms).

### b) Write Policy Comparison

| Strategy | Write Latency | Consistency Risk | Best Fit |
| --- | --- | --- | --- |
| Write-Through | Higher (~8ms) | Very low | Financial ledgers & inventory |
| Write-Back (Behind) | Lowest (~0.6ms) | Data loss on crash | Analytics counters & logs |
| Write-Around | Moderate | Stale reads until TTL | Write-heavy archival streams |

- Always pair cache keys with bounded TTLs and jittered expiration to prevent synchronized thundering-herd spikes.`;

export function createSeedTabs(): NoteTab[] {
  const now = Date.now();
  return [
    {
      id: "tab-chapter-8",
      title: "chapter 8",
      customTitle: true,
      content: SAMPLE_PERSIAN_NOTE,
      scrollRendered: 0,
      scrollRaw: 0,
      updatedAt: now,
    },
    {
      id: "tab-untitled-2",
      title: "Untitled note",
      customTitle: false,
      content: SAMPLE_ENGLISH_NOTE,
      scrollRendered: 0,
      scrollRaw: 0,
      updatedAt: now - 1000,
    },
  ];
}

export function loadWorkspace(): PersistedWorkspace {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      const seed = createSeedTabs();
      return { tabs: seed, activeTabId: seed[0].id, viewMode: "rendered" };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
    if (!Array.isArray(parsed.tabs) || parsed.tabs.length === 0) {
      const seed = createSeedTabs();
      return { tabs: seed, activeTabId: seed[0].id, viewMode: "rendered" };
    }
    const validActive = parsed.tabs.some((t) => t.id === parsed.activeTabId)
      ? (parsed.activeTabId as string)
      : parsed.tabs[0].id;
    const validMode: ViewMode = parsed.viewMode === "raw" ? "raw" : "rendered";
    return {
      tabs: parsed.tabs,
      activeTabId: validActive,
      viewMode: validMode,
    };
  } catch {
    const seed = createSeedTabs();
    return { tabs: seed, activeTabId: seed[0].id, viewMode: "rendered" };
  }
}

export function saveWorkspace(workspace: PersistedWorkspace): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

export function createEmptyTab(index = 1): NoteTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: index > 1 ? `Untitled note ${index}` : "Untitled note",
    customTitle: false,
    content: "",
    scrollRendered: 0,
    scrollRaw: 0,
    updatedAt: Date.now(),
  };
}
