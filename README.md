# 🛠️ Backend Mock — Hướng Dẫn Tích Hợp Relayer Để Gọi Hàm `joinContest`

Thư mục này chứa code mẫu giả lập **Backend** thực hiện giao dịch **Gasless (Miễn phí gas)** thông qua **Relayer (`rv-blockchain-relayer`)**.

---

## 🎯 Mục Tiêu Đăng Ký / Kiến Trúc

Trong mô hình **Custodial Wallet**:
- Backend của bạn lưu trữ và quản lý `Private Key` của User trong Database (sau khi đăng ký bằng Email/SĐT).
- Khi User muốn thực hiện hành động trên Blockchain (ví dụ `joinContest`), **Frontend KHÔNG tương tác trực tiếp với Ví/Relayer**.
- **Luồng xử lý**: 
  1. `Frontend` gửi HTTP request lên `Backend` của bạn (ví dụ: `POST /api/contest/join`).
  2. `Backend` lấy `Private Key` của User từ DB ra RAM.
  3. `Backend` tự ký chữ ký chuẩn **EIP-712** off-chain.
  4. `Backend` gửi chữ ký sang **Relayer API (`POST /relay`)**.
  5. **Relayer** dùng ví Relayer của nó để trả phí gas POL và đẩy transaction vào `ERC2771Forwarder`.
  6. On-chain `_msgSender()` nhận diện chính xác address của User, mặc dù ví Relayer là bên trả tiền gas.

---

## 🚀 Hướng Dẫn Cài Đặt & Chạy Demo CLI

### 1. Cài đặt Dependencies

Tại thư mục `test-joincontest-backend`:
```bash
npm install
```

### 2. Cấu hình Environment (Tùy chọn)

Có thể tạo file `.env` từ `.env.example` nếu muốn đổi URL Relayer hoặc các địa chỉ Contract:
```bash
cp .env.example .env
```

Cấu hình mặc định:
- **Relayer URL**: `http://localhost:8787`
- **Contest Proxy Address**: `0xb4D61780E8F71516f387c8AEcb7caaf729e92A93`
- **Forwarder Address**: `0xC1F1B7763bFBcD0F3050dc3Cb0EeDdD06fC045c3`
- **Chain ID**: `137` (Polygon Mainnet)

### 3. Chạy Demo CLI Terminal

Chạy lệnh sau trên Terminal:
```bash
npm start
```

Màn hình Terminal sẽ hỏi tương tác:
1. **Contest ID**: Nhập ID contest (Mặc định `1`).
2. **Private Key của User**: Nhập Private Key dạng `0x...`.
3. Nhấn **[ENTER]** để xác nhận và quan sát từng bước xử lý.

---

## 📊 Phân Tích 5 Bước Xử Lý Trong Code (`index.js`)

Dev Backend chỉ cần chú ý 5 bước quan trọng sau trong file [`index.js`](file:///Users/quelannguyen/workspace/rongviet_blockchain/NEW_DEPLOY/test-joincontest-backend/index.js):

### Bước 1: Khởi tạo Wallet & Lấy Nonce từ Relayer
```javascript
const userWallet = new ethers.Wallet(userPrivateKeyInDB);

// Lấy forwarderNonce của User từ API Relayer
const nonceRes = await fetch(`${RELAYER_URL}/forwarder/nonce/${userWallet.address}`);
const { forwarderNonce } = await nonceRes.json();
```

### Bước 2: Encode Calldata Hàm `joinContest`
```javascript
const contestInterface = new ethers.Interface(["function joinContest(uint256 contestId) external"]);
const calldata = contestInterface.encodeFunctionData("joinContest", [contestId]);
```

### Bước 3: Tạo EIP-712 ForwardRequest Struct & Ký Off-chain
```javascript
const deadline = Math.floor(Date.now() / 1000) + 3600; // Hạn chót

const forwardRequest = {
  from: userWallet.address,
  to: CONTEST_ADDRESS,
  value: "0",
  gas: "300000",
  nonce: forwarderNonce,
  deadline: deadline,
  data: calldata
};

const domain = {
  name: "RVTForwarder",
  version: "1",
  chainId: 137,
  verifyingContract: FORWARDER_ADDRESS
};

const types = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" }
  ]
};

// Ký bằng Private Key trong RAM (Không cần MetaMask)
const signature = await userWallet.signTypedData(domain, types, forwardRequest);
```

### Bước 4: Gọi HTTP POST /relay Sang Relayer
```javascript
const response = await fetch(`${RELAYER_URL}/relay`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    request: {
      ...forwardRequest,
      signature
    }
  })
});

const { jobId, status, txHash } = await response.json();
```

### Bước 5: Polling Trạng Thái Job (Tùy chọn)
```javascript
const jobRes = await fetch(`${RELAYER_URL}/relay/${jobId}`);
const job = await jobRes.json();
// job.status có các trạng thái: "QUEUED", "SUBMITTED", "CONFIRMED", "MINED_REVERTED", "FAILED_SUBMIT"
```

---

## 🔒 Lưu Ý An Toàn Dành Cho Backend Dev

1. **Quản lý Private Key**: Private Key lấy từ Database nên được mã hóa (AES-256-GCM). Khi giải mã ra bộ nhớ RAM để `signTypedData()`, cần dọn dẹp biến ngay khi ký xong.
2. **Rate Limit**: Service Relayer có cấu hình rate limit theo mỗi `from` address (Mặc định 30 request/phút).
3. **Allowlist**: Relayer chỉ chấp nhận các hàm nằm trong allowlist (`joinContest`, `donateToContest`, `acceptOwnership`...). Nếu gọi hàm không được allowlist hỗ trợ, Relayer sẽ trả về HTTP 422.
