import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { ethers } from "ethers";
import "dotenv/config";

// --- CONFIGURATION ---
const RELAYER_URL = process.env.RELAYER_URL || "http://localhost:8787";
const CONTEST_ADDRESS = process.env.CONTEST_ADDRESS || "0xb4D61780E8F71516f387c8AEcb7caaf729e92A93";
const FORWARDER_ADDRESS = process.env.FORWARDER_ADDRESS || "0xC1F1B7763bFBcD0F3050dc3Cb0EeDdD06fC045c3";
const FORWARDER_NAME = process.env.FORWARDER_NAME || "RVTForwarder";
const CHAIN_ID = Number(process.env.CHAIN_ID || 137);

// ABI tối giản cho hàm joinContest
const CONTEST_ABI = [
  "function joinContest(uint256 contestId) external"
];

// EIP-712 ForwardRequest Types (theo chuẩn OpenZeppelin ERC2771Forwarder)
const EIP712_TYPES = {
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

async function main() {
  console.log("==================================================================");
  console.log("🤖 BACKEND MOCK CLI - JOIN CONTEST GASLESS VIA RELAYER");
  console.log("==================================================================");
  console.log(`📌 Config:`);
  console.log(` - Relayer URL:       ${RELAYER_URL}`);
  console.log(` - Contest Address:   ${CONTEST_ADDRESS}`);
  console.log(` - Forwarder Address: ${FORWARDER_ADDRESS}`);
  console.log(` - Chain ID:          ${CHAIN_ID}`);
  console.log("==================================================================\n");

  const rl = readline.createInterface({ input, output });

  try {
    // 1. Hỏi nhập Contest ID
    const inputContestId = await rl.question("👉 Nhập Contest ID (Mặc định: 1): ");
    const contestId = (inputContestId.trim() || "1");

    // 2. Hỏi nhập Private Key của User
    let privateKey = await rl.question("🔐 Nhập Private Key của User (0x...): ");
    privateKey = privateKey.trim();

    if (!privateKey) {
      console.error("\n❌ Lỗi: Private Key không được để trống!");
      process.exit(1);
    }
    if (!privateKey.startsWith("0x")) {
      privateKey = "0x" + privateKey;
    }

    if (privateKey.length !== 66) {
      console.error("\n❌ Lỗi: Private Key không hợp lệ (Phải đúng 64 kí tự hex + 0x)!");
      process.exit(1);
    }

    // 3. Khởi tạo Wallet từ Private Key
    const userWallet = new ethers.Wallet(privateKey);
    console.log(`\n✅ Khởi tạo thành công User Wallet Address: ${userWallet.address}`);

    // 4. Chờ người dùng nhấn Enter để xác nhận gửi request
    await rl.question("\n🚀 Nhấn [ENTER] để bắt đầu gửi giao dịch sang Relayer...");

    console.log("\n------------------------------------------------------------------");
    console.log("⏳ BƯỚC 1: Lấy forwarderNonce của User từ Relayer...");
    const nonceUrl = `${RELAYER_URL}/forwarder/nonce/${userWallet.address}`;
    const nonceRes = await fetch(nonceUrl);
    if (!nonceRes.ok) {
      throw new Error(`Không thể lấy nonce từ Relayer (${nonceRes.status} ${nonceRes.statusText})`);
    }
    const nonceData = await nonceRes.json();
    const forwarderNonce = nonceData.forwarderNonce;
    console.log(`   --> forwarderNonce hiện tại của user = ${forwarderNonce}`);

    console.log("\n⏳ BƯỚC 2: Mã hóa calldata cho hàm joinContest(contestId)...");
    const contestInterface = new ethers.Interface(CONTEST_ABI);
    const calldata = contestInterface.encodeFunctionData("joinContest", [contestId]);
    console.log(`   --> Calldata: ${calldata}`);

    console.log("\n⏳ BƯỚC 3: Tạo struct ForwardRequest & Ký chữ ký EIP-712 off-chain...");
    const deadline = Math.floor(Date.now() / 1000) + 3600; // Hạn chót 1 giờ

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
      name: FORWARDER_NAME,
      version: "1",
      chainId: CHAIN_ID,
      verifyingContract: FORWARDER_ADDRESS
    };

    // Backend tự ký bằng Private Key ở bộ nhớ RAM
    const signature = await userWallet.signTypedData(domain, EIP712_TYPES, forwardRequest);
    console.log(`   --> Signature sinh ra: ${signature.slice(0, 20)}...${signature.slice(-20)}`);

    console.log("\n⏳ BƯỚC 4: Gửi HTTP POST /relay sang Relayer...");
    const relayPayload = {
      request: {
        ...forwardRequest,
        signature: signature
      },
      meta: {
        source: "backend-mock-cli",
        contestId: contestId
      }
    };

    const relayRes = await fetch(`${RELAYER_URL}/relay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(relayPayload)
    });

    const relayResult = await relayRes.json();

    if (!relayRes.ok && relayRes.status !== 202) {
      console.error("\n❌ Relayer từ chối request:", relayResult);
      process.exit(1);
    }

    console.log("\n✅ Gửi thành công sang Relayer!");
    console.log(`   - Status Code: ${relayRes.status}`);
    console.log(`   - Job ID:      ${relayResult.jobId}`);
    console.log(`   - Initial Status: ${relayResult.status}`);
    if (relayResult.txHash) {
      console.log(`   - Tx Hash:     ${relayResult.txHash}`);
    }

    console.log("\n⏳ BƯỚC 5: Polling trạng thái Job từ Relayer...");
    await pollJobStatus(relayResult.jobId);

  } catch (error) {
    console.error("\n❌ Đã xảy ra lỗi:", error.message || error);
  } finally {
    rl.close();
  }
}

// Hàm polling kiểm tra trạng thái giao dịch từ Relayer
async function pollJobStatus(jobId) {
  const pollUrl = `${RELAYER_URL}/relay/${jobId}`;
  let attempts = 0;
  const maxAttempts = 30;

  while (attempts < maxAttempts) {
    attempts++;
    await new Promise(r => setTimeout(r, 2000)); // Chờ 2 giây

    try {
      const res = await fetch(pollUrl);
      if (!res.ok) continue;
      const job = await res.json();

      console.log(`   [Attempt ${attempts}] Trạng thái Job: ${job.status}`);

      if (job.status === "CONFIRMED" || job.status === "mined") {
        console.log("\n==================================================================");
        console.log("🎉 GIAO DỊCH ĐÃ ĐƯỢC XÁC NHẬN THÀNH CÔNG TRÊN BLOCKCHAIN!");
        console.log(` - Transaction Hash: ${job.txHash}`);
        console.log(` - Block Number:     ${job.blockNumber}`);
        console.log("==================================================================");
        return;
      }

      if (job.status === "MINED_REVERTED" || job.status === "failed" || job.status === "FAILED_SUBMIT") {
        console.error("\n❌ Giao dịch bị Revert/Thất bại trên Blockchain:", job.error || job.status);
        return;
      }
    } catch (err) {
      // bỏ qua lỗi rải rác khi polling
    }
  }

  console.log("\n⚠️ Hết thời gian chờ (Timeout). Hãy kiểm tra lại sau với Job ID:", jobId);
}

main();
