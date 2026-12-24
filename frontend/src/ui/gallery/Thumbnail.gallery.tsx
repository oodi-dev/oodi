import { useState } from 'react';
import { Heading, Text } from '../Text';
import { Thumbnail } from '../Thumbnail';
import photo from './photo.svg';

const IMAGES = [
  { name: 'desktop.png', src: photo },
  { name: 'phone in the light scheme.png', src: photo },
  { name: 'broken.heic', src: 'data:image/png;base64,broken' },
];

export default function Thumbnails() {
  const [images, setImages] = useState(IMAGES);
  const [current, setCurrent] = useState(0);
  const at = Math.min(current, images.length - 1);
  return (
    <>
      <Heading level={3}>To send</Heading>
      <div className="flex items-center gap-2">
        {images.map((image, index) => (
          <Thumbnail
            key={image.name}
            {...image}
            selected={index === at}
            onPointerEnter={() => setCurrent(index)}
            onFocus={() => setCurrent(index)}
            onRemove={() => setImages(images.filter((other) => other !== image))}
          />
        ))}
        <Text variant="supporting" role="status">
          {images[at]?.name ?? 'No images'}
        </Text>
      </div>
      <Heading level={3}>Only shown, and in little room</Heading>
      <div className="flex max-w-24 items-center gap-1">
        {IMAGES.map((image) => (
          <Thumbnail key={image.name} {...image} className="min-w-7 shrink" />
        ))}
      </div>
    </>
  );
}
