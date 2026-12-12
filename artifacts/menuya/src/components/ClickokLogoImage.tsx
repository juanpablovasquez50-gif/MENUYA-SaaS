import * as React from 'react';

type ClickokLogoImageProps = {
  inverse?: boolean;
  width?: number | string;
  className?: string;
};

export default function ClickokLogoImage({ inverse = false, width, className = '' }: ClickokLogoImageProps) {
  return (
    <img
      className={['clickok-logo-image', className].filter(Boolean).join(' ')}
      src={inverse ? '/brand-clickok-dark.svg' : '/brand-clickok-light.svg'}
      alt="CLICKOK"
      width={width}
      height="48"
      loading="eager"
      decoding="async"
    />
  );
}
