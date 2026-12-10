# Подтверждение параметров Circle USDC на Base

Проверка выполнена 7 декабря 2026 года. Адреса сверены с Circle и explorers; metadata и `DOMAIN_SEPARATOR()` прочитаны с обеих сетей только через read-only JSON-RPC.

## Подтверждённые контракты и параметры

**Base Mainnet:** chain ID `8453`; USDC proxy `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`; `implementation()` возвращает `0x2Ce6311ddAE708829bc0784C967b7d77D19FD779`. RPC getters вернули `name = "USD Coin"`, `symbol = "USDC"`, `decimals = 6`, `version = "2"`. On-chain `DOMAIN_SEPARATOR()` равен `0x02fa7265e7c5d81118673727957699e4d68f74cd74b7db77da710fe8a2c7834f`. Адреса Circle и explorer implementation подтверждают прокси/implementation пару. [1] [2] [3]

**Base Sepolia:** chain ID `84532`; USDC proxy `0x036CbD53842c5426634e7929541eC2318f3dCF7e`; `implementation()` возвращает `0xd74cc5d436923b8ba2c179b4bCA2841D8A52C5B5`. RPC getters вернули `name = "USDC"`, `symbol = "USDC"`, `decimals = 6`, `version = "2"`. On-chain `DOMAIN_SEPARATOR()` равен `0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818`. Circle обозначает Base Sepolia как тестовую сеть; эти токены не имеют финансовой ценности. [1] [4] [5] [6]

Оба on-chain separator были пересчитаны по `EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)` с фактическим `name`, version `2`, соответствующим chain ID и адресом **proxy** токена как `verifyingContract`; хэши совпали побайтно. Следовательно, buyer typed-data не может использовать одно и то же доменное имя на обеих сетях: Mainnet использует `USD Coin`, Sepolia — `USDC`. Circle helper включает адрес контракта в domain. [7] [8] [9]

## Проверенный `receiveWithAuthorization` ABI

Verified ABI Base Mainnet implementation на BaseScan и Base Sepolia implementation в Blockscout (`is_verified: true`, `FiatTokenV2_2`) содержит **оба overload**:

- `receiveWithAuthorization(address,address,uint256,uint256,uint256,bytes32,bytes signature)`;
- `receiveWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8 v,bytes32 r,bytes32 s)`.

Поэтому интерфейс `NetthouseFeeSplitter`, вызывающий overload с отдельными `v,r,s`, совместим с обеими Base USDC реализациями; менять ABI прототипа не требуется. Предварительное подозрение о несовместимости возникло потому, что открытый Circle `FiatTokenV2_2.sol` показывает `bytes signature` overload, но не заменяет проверку полного deployed ABI. Verified explorer ABI подтверждает также `v,r,s`. [3] [6] [7]

## Метод и ограничения проверки

Выполнены только `eth_chainId`, `eth_getCode`, `eth_call` getters `implementation()`, `name()`, `symbol()`, `decimals()`, `version()` и `DOMAIN_SEPARATOR()`. Code присутствует на proxy и implementation. Ни сообщение, ни транзакция не подписывались; не вызывались `eth_sendTransaction` или `eth_sendRawTransaction`; deploy и перевод токенов не выполнялись.

Base docs публикует endpoints `https://mainnet.base.org` и `https://sepolia.base.org`, но они ответили HTTP 403 из этой Sandbox. Read-only запросы успешно выполнены через опубликованные PublicNode endpoints `https://base-rpc.publicnode.com` и `https://base-sepolia-rpc.publicnode.com`. [11] [12] [13]

## References

[1]: https://developers.circle.com/stablecoins/usdc-contract-addresses "Circle USDC contract addresses"
[2]: https://basescan.org/address/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 "Base Mainnet USDC proxy"
[3]: https://basescan.org/address/0x2Ce6311ddAE708829bc0784C967b7d77D19FD779 "Base Mainnet USDC implementation and verified ABI"
[4]: https://base-sepolia.blockscout.com/address/0x036CbD53842c5426634e7929541eC2318f3dCF7e "Base Sepolia USDC proxy"
[5]: https://base-sepolia.blockscout.com/address/0xd74cc5d436923b8ba2c179b4bCA2841D8A52C5B5 "Base Sepolia FiatTokenV2_2 implementation"
[6]: https://base-sepolia.blockscout.com/api/v2/smart-contracts/0xd74cc5d436923b8ba2c179b4bCA2841D8A52C5B5 "Base Sepolia verified contract ABI and metadata"
[7]: https://github.com/circlefin/stablecoin-evm/blob/master/contracts/v2/FiatTokenV2_2.sol "Circle FiatTokenV2_2 source"
[8]: https://github.com/circlefin/stablecoin-evm/blob/master/contracts/util/EIP712.sol "Circle EIP712 domain helper"
[9]: https://github.com/circlefin/stablecoin-evm/blob/master/contracts/v2/EIP712Domain.sol "Circle EIP712Domain getter"
[10]: https://eips.ethereum.org/EIPS/eip-3009 "EIP-3009 authorization interface"
[11]: https://docs.base.org/base-chain/api-reference/rpc-overview "Base JSON-RPC overview"
[12]: https://base.publicnode.com/ "PublicNode Base Mainnet RPC"
[13]: https://base.publicnode.com/?sepolia "PublicNode Base Sepolia RPC"
