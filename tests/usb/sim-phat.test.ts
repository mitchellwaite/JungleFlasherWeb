import { describe, expect, it } from 'vitest';
import {
  buildPhatImage,
  PHAT_IMAGE_SIZE,
  readPhatImageKey,
  SIM_PHAT_KEY,
  SimSpiFlash,
} from '../../src/usb/sim';

const bytes = (...b: number[]) => Uint8Array.from(b);

describe('the simulated SPI flash', () => {
  it('identifies, programs (ANDing), erases and honours WEL and the protect bits', () => {
    const chip = new SimSpiFlash({ eraseMs: 50 });
    expect(Array.from(chip.transact(bytes(0x90, 0, 0, 0), 2))).toEqual([0xbf, 0x43]);
    chip.transact(bytes(0x02, 0, 0, 0, 0x0f), 0); // no WREN: ignored
    expect(chip.data[0]).toBe(0xff);
    chip.transact(bytes(0x06), 0);
    expect(chip.status).toBe(2);
    chip.transact(bytes(0x02, 0, 0, 0, 0x0f), 0);
    chip.transact(bytes(0x06), 0);
    chip.transact(bytes(0x02, 0, 0, 0, 0xf3), 0);
    expect(chip.data[0]).toBe(0x03);
    chip.transact(bytes(0x06), 0);
    chip.transact(bytes(0x01, 0x8c), 0);
    expect(chip.status).toBe(0x8c);
    chip.transact(bytes(0x06), 0);
    chip.transact(bytes(0x60), 0); // protected: ignored
    expect(chip.data[0]).toBe(0x03);
    chip.transact(bytes(0x06), 0);
    chip.transact(bytes(0x01, 0), 0);
    chip.transact(bytes(0x06), 0);
    chip.transact(bytes(0x60), 0);
    expect(chip.status & 1).toBe(1);
    expect(chip.waitIdle(10).ok).toBe(false);
    expect(chip.waitIdle(100).ok).toBe(true);
    expect(chip.status).toBe(0);
    expect(chip.data.every((b) => b === 0xff)).toBe(true);
  });
});

describe('the synthetic phat image', () => {
  it('is 256 KB and carries the key where the parser reads it', () => {
    const image = buildPhatImage();
    expect(image).toHaveLength(PHAT_IMAGE_SIZE);
    expect(readPhatImageKey(image)?.every((b, i) => b === SIM_PHAT_KEY[i])).toBe(true);
    expect(readPhatImageKey(new Uint8Array(PHAT_IMAGE_SIZE))).toBeNull();
  });
});
