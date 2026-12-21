import { constants as cryptoConstants, createHash, createPublicKey, publicEncrypt, randomInt, randomUUID } from 'node:crypto';

export const CAPCUT_API_ORIGIN = 'https://editor-api-sg.capcutapi.com';
export const CAPCUT_APP_VERSION = '8.7.0';
export const CAPCUT_APP_ID = '359289';

const CAPCUT_RSA_PUBLIC_KEY = createPublicKey(`-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmTd34Lw4b7IuldSXh/zY
CMla+ITdGG5TeWz6ad+OySd4r+IrY45AoqrYUxhQ2dl+7z+i7r/5vEa8rr39BYfB
8AGMQLmZA8HmgpWBsqrn/V6daUALkKnkLb70Fn32CJigIuGXAYqxUdGuI340aC+0
v5Es3puJsHyzf01/AelE4Cdc6bZhQrASJLBh8R3BQToYClmDVSDUQk28o8sl/guA
Z4n303Vj+6Siv1HayPCdV6kpVVnMBAG4+umUbwGmn132N3fgpzLarFF3XyWmS1zh
D/J07iM/rP8GDO9IskHNHd2phrO0G6KzrcFAnTBHjVv+hCBEfzN/no3FNA9AuC36
mwIDAQAB
-----END PUBLIC KEY-----`);

const BABI_PARAM = {
  feature_entrance: 'editor',
  feature_entrance_detail: 'editor-feature-text_to_speech',
  feature_key: 'text_to_speech',
  scenario: 'video_editor',
};

const md5Hex = (input) => createHash('md5').update(input, 'utf8').digest('hex');

export function createSimulatedDevice(platform = 'windows') {
  const makeId = () => '7' + Array.from({ length: 18 }, () => randomInt(10)).join('');
  return {
    deviceId: makeId(),
    installId: makeId(),
    platform: platform === 'mac' ? 'mac' : 'windows',
  };
}

export function validateDevice(device) {
  if (
    !device ||
    !/^7\d{18}$/.test(device.deviceId) ||
    !/^7\d{18}$/.test(device.installId) ||
    !['mac', 'windows'].includes(device.platform)
  ) {
    throw new Error('Thông tin thiết bị CapCut TTS không hợp lệ.');
  }
}

export function escapeSsmlText(rawText) {
  return String(rawText ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function signRequestPath(apiPath, deviceTime, deviceId) {
  return md5Hex(`9e2c|${apiPath.slice(-7)}|3|${CAPCUT_APP_VERSION}|${deviceTime}|${deviceId}|11ac`);
}

function rsaEncryptBase64(plainText) {
  return publicEncrypt(
    {
      key: CAPCUT_RSA_PUBLIC_KEY,
      padding: cryptoConstants.RSA_PKCS1_PADDING,
    },
    Buffer.from(plainText, 'utf8'),
  ).toString('base64');
}

function buildSignedRequest(apiPath, bodyObj, device, nowMs, includeRegion) {
  validateDevice(device);
  const body = JSON.stringify(bodyObj);
  const isMac = device.platform === 'mac';

  const query = new URLSearchParams({
    app_name: 'CapCut',
    device_type: isMac ? 'MacBookPro17,1' : 'Windows',
    os_version: isMac ? '15.7.4' : '10.0.22631',
    channel: 'capcutpc_google',
    version_name: CAPCUT_APP_VERSION,
    device_brand: isMac ? 'MacBookPro17,1' : 'Windows',
    device_id: device.deviceId,
    iid: device.installId,
    version_code: CAPCUT_APP_VERSION,
    device_platform: device.platform,
    aid: CAPCUT_APP_ID,
  });

  if (includeRegion) {
    query.set('region', 'VN');
    query.set('babi_param', JSON.stringify(BABI_PARAM));
  }

  const deviceTime = String(Math.floor(nowMs / 1000));
  return {
    url: `${CAPCUT_API_ORIGIN}${apiPath}?${query.toString()}`,
    body,
    headers: {
      'content-type': 'application/json',
      appvr: CAPCUT_APP_VERSION,
      ch: 'capcutpc_google',
      'device-time': deviceTime,
      lan: 'vi-VN',
      loc: 'VN',
      pf: '3',
      'sign-ver': '1',
      tdid: device.deviceId,
      'x-ss-stub': md5Hex(body),
      'x-ss-dp': CAPCUT_APP_ID,
      'x-khronos': deviceTime,
      'user-agent': 'Cronet/TTNetVersion:1d7cc3b1 2025-07-16 QuicVersion:52c2b40d 2025-04-03',
      'store-country-code': 'vn',
      'store-country-code-src': 'did',
      'is-dispatch-us-ttp': '0',
      'is-app-region-us-ttp': '0',
      'app-sdk-version': CAPCUT_APP_VERSION,
      appid: CAPCUT_APP_ID,
      sign: signRequestPath(apiPath, deviceTime, device.deviceId),
      'accept-encoding': 'gzip, deflate',
      'x-tt-trace-id': `00-${randomUUID().replaceAll('-', '')}-${randomUUID().replaceAll('-', '').slice(0, 16)}-01`,
    },
  };
}

export function buildCreateTaskRequest(
  { voice, resourceId, platform = '11labs', text, rate = 1.0, language = 'en-US' },
  device,
  nowMs = Date.now(),
) {
  if (!voice || !/^\d{1,30}$/.test(String(resourceId)) || !['sami', '11labs', 'microsoft'].includes(platform)) {
    throw new Error('Cấu hình giọng đọc TTS không hợp lệ.');
  }
  const numRate = Number(rate) || 1;
  const rateStr = Number.isInteger(numRate) ? `${numRate}.0` : String(numRate);

  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${language}">
    <voice name="${voice}" mock_tone_info="" platform="${platform}" resource_id="${resourceId}" emotion="" emotion_scale="0" style="" role="" moyin_emotion="" is_clone_tone="false" need_subtitle_timestamp="false">
        <prosody rate="${rateStr}">${escapeSsmlText(text)}</prosody>
    </voice>
</speak>`;

  const extraInfo = JSON.stringify({ benefit_info: {} });
  const payload = {
    audio_format: 'mp3',
    babi_param: JSON.stringify(BABI_PARAM),
    credit_disable: false,
    extra_info: extraInfo,
    need_merge_voice: false,
    need_subtitle_timestamp: false,
    scene: 'text_to_speech',
    ssml,
    sign: rsaEncryptBase64(
      `appid:${CAPCUT_APP_ID}&did:${device.deviceId}&creditDisable:false&ssml:${md5Hex(ssml)}&extraInfo:${extraInfo}`,
    ),
  };

  const bindId = randomUUID();
  const reqKey = `${platform}_text_to_speech`;

  return {
    bindId,
    reqKey,
    request: buildSignedRequest(
      '/lv/v1/common_task/new',
      {
        bind_id: bindId,
        can_queue: true,
        enter_from: 'text_to_speech',
        tasks: [
          {
            context: randomUUID(),
            payload: JSON.stringify(payload),
            req_key: reqKey,
            task_version: 'v3',
          },
        ],
      },
      device,
      nowMs,
      true,
    ),
  };
}

export function buildQueryTaskRequest({ id, token, bindId, deviceId, reqKey }, device, nowMs = Date.now()) {
  if (!id || !token || !bindId || deviceId !== device.deviceId || !/^(sami|11labs|microsoft)_text_to_speech$/.test(reqKey)) {
    throw new Error('Thông tin kiểm tra tác vụ TTS không hợp lệ.');
  }
  return buildSignedRequest(
    '/lv/v1/common_task/query',
    {
      tasks: [
        {
          bind_id: '',
          id,
          req_key: reqKey,
          task_version: 'v3',
          token,
        },
      ],
    },
    device,
    nowMs,
    false,
  );
}
