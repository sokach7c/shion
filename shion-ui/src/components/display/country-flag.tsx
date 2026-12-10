import { GlobeIcon as Globe } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useState } from 'react';

const countryCodes = new Map<string, string>();
const countryNames = ['zh-CN', 'zh-TW', 'en'].map(
  (locale) => new Intl.DisplayNames([locale], { type: 'region', fallback: 'none' }),
);
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// 国家为自由文本：只按标准名称或代码精确匹配，不做子串猜测。
for (const first of letters) {
  for (const second of letters) {
    const code = first + second;
    if (
      code === 'ZZ' ||
      new Intl.Locale(`und-${code}`).region !== code ||
      !countryNames.some((names) => names.of(code))
    )
      continue;
    countryCodes.set(code.toLowerCase(), code.toLowerCase());
    for (const names of countryNames) {
      const name = names.of(code);
      if (name) countryCodes.set(name.toLowerCase(), code.toLowerCase());
    }
  }
}
for (const [name, code] of [
  ['香港', 'hk'],
  ['中国香港', 'hk'],
  ['中國香港', 'hk'],
  ['澳门', 'mo'],
  ['澳門', 'mo'],
  ['中国澳门', 'mo'],
  ['中國澳門', 'mo'],
  ['台湾', 'tw'],
  ['台灣', 'tw'],
  ['臺灣', 'tw'],
  ['uk', 'gb'],
  ['usa', 'us'],
] as const)
  countryCodes.set(name, code);

function countryCode(country: string) {
  return countryCodes.get(country.trim().toLowerCase()) ?? null;
}

export function CountryFlag({ country, className = 'size-4' }: { country: string; className?: string }) {
  const code = countryCode(country);
  const [failedCode, setFailedCode] = useState<string | null>(null);

  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center ${className}`}>
      {code && code !== failedCode ? (
        <img
          key={code}
          src={`https://api.iconify.design/circle-flags/${code}.svg`}
          alt=""
          className="size-full rounded-full object-contain"
          loading="lazy"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={() => setFailedCode(code)}
        />
      ) : (
        <HugeiconsIcon aria-hidden="true" icon={Globe} className="size-[85%] text-fg-3" />
      )}
    </span>
  );
}
