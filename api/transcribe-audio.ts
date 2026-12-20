const audioMimeTypes = new Set([
  'audio/aac',
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/webm'
]);

const audioMimeByExtension: Record<string, string> = {
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  webm: 'audio/webm'
};

const maxAudioBytes = 200 * 1024 * 1024;
const geminiFilesUrl = 'https://generativelanguage.googleapis.com/v1beta/files';
const geminiUploadUrl = 'https://generativelanguage.googleapis.com/upload/v1beta/files';

class ApiError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' }
  });

const getGeminiError = async (response: Response) => {
  try {
    const body = await response.json() as { error?: { message?: string } };
    return body.error?.message || `Gemini trả về lỗi HTTP ${response.status}.`;
  } catch {
    return `Gemini trả về lỗi HTTP ${response.status}.`;
  }
};

const deleteGeminiFile = async (fileName: string, apiKey: string) => {
  const response = await fetch(`${geminiFilesUrl}/${fileName}`, {
    method: 'DELETE',
    headers: { 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok && response.status !== 404) {
    throw new ApiError(await getGeminiError(response), 502);
  }
};

const authenticateRequest = async (request: Request) => {
  const authorization = request.headers.get('authorization') || '';
  if (!authorization.startsWith('Bearer ')) {
    throw new ApiError('Vui lòng đăng nhập để sử dụng tính năng chuyển ghi âm.', 401);
  }

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anonKey) {
    throw new ApiError('Máy chủ chưa cấu hình xác thực Supabase.', 503);
  }

  const accessToken = authorization.slice('Bearer '.length).trim();
  const authResponse = await fetch(`${supabaseUrl.replace(/\/+$/u, '')}/auth/v1/user`, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`
    },
    signal: AbortSignal.timeout(10000)
  });
  if (!authResponse.ok) {
    throw new ApiError('Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Hãy đăng nhập lại.', 401);
  }

  const user = await authResponse.json() as { id?: string };
  if (!user.id) throw new ApiError('Không xác định được tài khoản đăng nhập.', 401);

  const profileUrl = new URL(`${supabaseUrl.replace(/\/+$/u, '')}/rest/v1/user_profiles`);
  profileUrl.searchParams.set('select', 'role');
  profileUrl.searchParams.set('user_id', `eq.${user.id}`);
  const profileResponse = await fetch(profileUrl, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`
    },
    signal: AbortSignal.timeout(10000)
  });
  if (!profileResponse.ok) {
    throw new ApiError('Không thể xác minh quyền tài khoản trên Supabase.', 403);
  }

  const profiles = await profileResponse.json() as Array<{ role?: string }>;
  if (!Array.isArray(profiles) ||
      !profiles.some(profile => ['admin', 'ke_toan', 'kho_to_dan'].includes(profile.role || ''))) {
    throw new ApiError('Tài khoản chưa được cấp quyền sử dụng ERP.', 403);
  }
};

const startGeminiUpload = async (
  fileName: string,
  fileSize: number,
  mimeType: string,
  apiKey: string
) => {
  const response = await fetch(geminiUploadUrl, {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(fileSize),
      'X-Goog-Upload-Header-Content-Type': mimeType,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ file: { display_name: fileName.slice(0, 100) } }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new ApiError(await getGeminiError(response), 502);

  const uploadUrl = response.headers.get('x-goog-upload-url');
  if (!uploadUrl) throw new ApiError('Gemini không trả về địa chỉ tải tệp lên.', 502);
  return uploadUrl;
};

const waitForGeminiFile = async (fileName: string, apiKey: string) => {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await fetch(`${geminiFilesUrl}/${fileName}`, {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new ApiError(await getGeminiError(response), 502);

    const file = await response.json() as { state?: string };
    if (file.state === 'ACTIVE') return;
    if (file.state === 'FAILED') throw new ApiError('Gemini không thể xử lý định dạng hoặc nội dung tệp ghi âm.', 422);
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new ApiError('Gemini đang xử lý tệp quá lâu. Hãy thử lại sau.', 504);
};

const transcribeGeminiFile = async (
  fileName: string,
  fileUri: string,
  mimeType: string,
  apiKey: string
) => {
  await waitForGeminiFile(fileName, apiKey);

  const response = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        contents: [{
          parts: [
            {
              text: [
                'Bóc băng chính xác lời nói tiếng Việt trong tệp ghi âm, giữ nguyên ý và thông tin, không thêm nội dung không nghe thấy.',
                'Ngữ cảnh là xưởng sản xuất hàng lục bình: tổ đan, khung sơn, hợp đồng, hàng đạt, hàng loại, đơn vị bộ và cái lẻ.',
                'Khi nghe mã hợp đồng được đọc rời từng chữ hoặc chữ số, giữ nguyên đầy đủ từng ký tự và từ “xẹt”/“gạch chéo” trong bản chép.',
                'Chỉnh dấu câu và ngắt đoạn/xuống dòng hợp lý để tạo văn bản sạch, dễ đọc. Giữ nguyên cách gọi đơn vị; không tự quy đổi bộ ra cái hoặc thêm số liệu.',
                'Chỉ trả về phần lời đã bóc băng, không tiêu đề, lời dẫn, giải thích hay nhãn người nói.'
              ].join(' ')
            },
            { file_data: { mime_type: mimeType, file_uri: fileUri } }
          ]
        }],
        generationConfig: { temperature: 0.1 }
      }),
      signal: AbortSignal.timeout(600000)
    }
  );
  if (!response.ok) throw new ApiError(await getGeminiError(response), 502);

  const result = await response.json() as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = result.candidates?.[0]?.content?.parts
    ?.map(part => part.text || '')
    .join('')
    .trim();
  if (!text) throw new ApiError('Gemini không nhận diện được lời nói trong tệp ghi âm.', 422);
  return text;
};

export default {
  async fetch(request: Request) {
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Phương thức yêu cầu không được hỗ trợ.' }, 405);
    }

    try {
      await authenticateRequest(request);
      const apiKey = process.env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        throw new ApiError('Chưa cấu hình GEMINI_API_KEY ở môi trường máy chủ.', 503);
      }

      let body: Record<string, unknown>;
      try {
        body = await request.json() as Record<string, unknown>;
      } catch {
        throw new ApiError('Dữ liệu yêu cầu không hợp lệ.', 400);
      }

      if (body.action === 'start') {
        const fileName = typeof body.fileName === 'string' ? body.fileName : '';
        const extension = fileName.split('.').pop()?.toLowerCase() || '';
        const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
        const fileSize = Number(body.fileSize);
        if (audioMimeByExtension[extension] !== mimeType || !audioMimeTypes.has(mimeType)) {
          throw new ApiError('Định dạng ghi âm không được hỗ trợ.', 400);
        }
        if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > maxAudioBytes) {
          throw new ApiError('Tệp ghi âm phải có dung lượng lớn hơn 0 và không vượt quá 200 MB.', 400);
        }
        const uploadUrl = await startGeminiUpload(fileName, fileSize, mimeType, apiKey);
        return jsonResponse({ uploadUrl });
      }

      const fileName = typeof body.fileName === 'string' ? body.fileName : '';
      if (!/^files\/[A-Za-z0-9_-]+$/u.test(fileName)) {
        throw new ApiError('Thông tin tệp Gemini không hợp lệ.', 400);
      }

      if (body.action === 'cleanup') {
        await deleteGeminiFile(fileName, apiKey);
        return jsonResponse({ deleted: true });
      }

      if (body.action !== 'transcribe') {
        throw new ApiError('Tác vụ chuyển ghi âm không hợp lệ.', 400);
      }

      const fileUri = typeof body.fileUri === 'string' ? body.fileUri : '';
      const mimeType = typeof body.mimeType === 'string' ? body.mimeType : '';
      let parsedUri: URL;
      try {
        parsedUri = new URL(fileUri);
      } catch {
        throw new ApiError('Địa chỉ tệp ghi âm Gemini không hợp lệ.', 400);
      }
      const fileId = fileName.slice('files/'.length);
      if (
        parsedUri.origin !== 'https://generativelanguage.googleapis.com' ||
        parsedUri.pathname !== `/v1beta/files/${fileId}` ||
        !audioMimeTypes.has(mimeType)
      ) {
        throw new ApiError('Thông tin tệp ghi âm Gemini không hợp lệ.', 400);
      }

      let text: string;
      let cleanupWarning = '';
      try {
        text = await transcribeGeminiFile(fileName, fileUri, mimeType, apiKey);
      } finally {
        try {
          await deleteGeminiFile(fileName, apiKey);
        } catch (cleanupError) {
          console.error('Không thể xóa tệp ghi âm tạm trên Gemini.', cleanupError);
          cleanupWarning = ' Bản ghi đã được chuyển, nhưng Gemini chưa xác nhận xóa tệp ghi âm tạm.';
        }
      }
      return jsonResponse({ text, cleanupWarning });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 502;
      const message = error instanceof Error ? error.message : 'Không thể chuyển ghi âm thành văn bản.';
      if (!(error instanceof ApiError)) console.error('Gemini audio transcription failed.', error);
      return jsonResponse({ error: message }, status);
    }
  }
};
