import ExcelJS from 'exceljs';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { sniffFile } from './file-sniff.ts';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]);

async function workbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Sheet1').addRow(['a', 1]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('sniffFile', () => {
  it('accepts a PDF header named .pdf', () => {
    expect(sniffFile(Buffer.from('%PDF-1.7\n...'), 'contract.pdf')).toBe('pdf');
  });

  it('accepts png and jpeg', () => {
    expect(sniffFile(PNG, 'id.PNG')).toBe('png');
    expect(sniffFile(JPEG, 'id.jpg')).toBe('jpeg');
    expect(sniffFile(JPEG, 'id.jpeg')).toBe('jpeg');
  });

  it('rejects an extension that disagrees with the bytes', () => {
    expect(sniffFile(PNG, 'photo.pdf')).toBeNull();
  });

  it('rejects an executable renamed .png', () => {
    expect(sniffFile(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), 'photo.png')).toBeNull();
  });

  it('accepts a generated workbook as xlsx and rejects it as .xlsm or .xls', async () => {
    const buf = await workbook();
    expect(sniffFile(buf, 'people.xlsx')).toBe('xlsx');
    expect(sniffFile(buf, 'people.xlsm')).toBeNull();
    expect(sniffFile(buf, 'people.xls')).toBeNull();
  });

  it('rejects a zip that is not a workbook and macro-enabled workbooks', () => {
    const plain = Buffer.from(zipSync({ 'a.txt': strToU8('x') }));
    expect(sniffFile(plain, 'a.xlsx')).toBeNull();
    const macroType = Buffer.from(
      zipSync({
        '[Content_Types].xml': strToU8(
          '<Types><Override ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>',
        ),
        'xl/workbook.xml': strToU8('<workbook/>'),
      }),
    );
    expect(sniffFile(macroType, 'a.xlsx')).toBeNull();
    const withVba = Buffer.from(
      zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'xl/workbook.xml': strToU8('<workbook/>'),
        'xl/vbaProject.bin': strToU8('x'),
      }),
    );
    expect(sniffFile(withVba, 'a.xlsx')).toBeNull();
  });

  it('accepts UTF-8 csv only with a .csv extension', () => {
    expect(sniffFile(Buffer.from('a,b\n1,2'), 'x.csv')).toBe('csv');
    expect(sniffFile(Buffer.from('a,b\n1,2'), 'x.txt')).toBeNull();
  });

  it('rejects csv bytes that are not UTF-8 (Windows-1252) or hold NUL', () => {
    expect(sniffFile(Buffer.from([0x50, 0x65, 0xf1, 0x61]), 'x.csv')).toBeNull();
    expect(sniffFile(Buffer.from([0x61, 0x2c, 0x00]), 'x.csv')).toBeNull();
  });
});
