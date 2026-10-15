// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Minimal Permit2 SignatureTransfer interface (canonical at 0x000000000022D473030F116dDEE9F6B43aC78BA3).
interface ISignatureTransfer {
    struct TokenPermissions {
        address token;
        uint256 amount;
    }

    struct PermitTransferFrom {
        TokenPermissions permitted;
        uint256 nonce;
        uint256 deadline;
    }

    struct SignatureTransferDetails {
        address to;
        uint256 requestedAmount;
    }

    function permitWitnessTransferFrom(
        PermitTransferFrom calldata permit,
        SignatureTransferDetails calldata transferDetails,
        address owner,
        bytes32 witness,
        string calldata witnessTypeString,
        bytes calldata signature
    ) external;
}

/// Uniswap SwapRouter02 (IV3SwapRouter) exact-output entrypoint.
interface IV3SwapRouter {
    struct ExactOutputParams {
        bytes path;
        address recipient;
        uint256 amountOut;
        uint256 amountInMaximum;
    }

    function exactOutput(ExactOutputParams calldata params) external payable returns (uint256 amountIn);
}

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title AnyTokenSettler
/// @notice Settlement contract for the x402 `exact-swap` scheme.
///
/// The payer signs ONE Permit2 witness transfer over whatever token they hold, capped at `maxIn`.
/// The witness binds the merchant (`payTo`), the asset the merchant wants (`tokenOut`), the exact
/// amount (`amountOut`) and the x402 resource. Anyone (normally the facilitator) can submit it;
/// the contract pulls up to `maxIn`, swaps to exactly `amountOut` of `tokenOut` delivered straight
/// to `payTo`, and refunds the unused input to the payer.
///
/// Trust model: the payer is protected by `maxIn` + `deadline`; the merchant by `amountOut` landing
/// at `payTo` or the whole tx reverting. The submitter only picks the route and can't redirect funds.
contract AnyTokenSettler {
    ISignatureTransfer public immutable PERMIT2;
    IV3SwapRouter public immutable ROUTER;

    bytes32 public constant PAYMENT_TYPEHASH =
        keccak256("Payment(address payTo,address tokenOut,uint256 amountOut,bytes32 resource)");

    /// Permit2 witness type string: "<WitnessName> witness)" + witness struct + TokenPermissions, alphabetical.
    string public constant WITNESS_TYPE_STRING =
        "Payment witness)Payment(address payTo,address tokenOut,uint256 amountOut,bytes32 resource)TokenPermissions(address token,uint256 amount)";

    struct Payment {
        address payTo;
        address tokenOut;
        uint256 amountOut;
        bytes32 resource;
    }

    event Settled(
        address indexed payer,
        address indexed payTo,
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256 amountOut,
        bytes32 indexed resource
    );

    error BadPath();
    error TransferFailed();

    constructor(ISignatureTransfer permit2, IV3SwapRouter router) {
        PERMIT2 = permit2;
        ROUTER = router;
    }

    /// @param path Uniswap V3 exact-output path, reversed: tokenOut | fee | ... | tokenIn. Ignored if tokenIn == tokenOut.
    function settle(
        ISignatureTransfer.PermitTransferFrom calldata permit,
        address payer,
        Payment calldata payment,
        bytes calldata path,
        bytes calldata signature
    ) external returns (uint256 amountIn) {
        address tokenIn = permit.permitted.token;
        uint256 maxIn = permit.permitted.amount;

        PERMIT2.permitWitnessTransferFrom(
            permit,
            ISignatureTransfer.SignatureTransferDetails({to: address(this), requestedAmount: maxIn}),
            payer,
            hashPayment(payment),
            WITNESS_TYPE_STRING,
            signature
        );

        if (tokenIn == payment.tokenOut) {
            amountIn = payment.amountOut;
            _transfer(tokenIn, payment.payTo, amountIn);
        } else {
            // Route is chosen by the submitter but must start at tokenOut and end at tokenIn,
            // otherwise payTo could be paid in the wrong asset.
            if (path.length < 43 || (path.length - 20) % 23 != 0) revert BadPath();
            if (address(bytes20(path[0:20])) != payment.tokenOut) revert BadPath();
            if (address(bytes20(path[path.length - 20:])) != tokenIn) revert BadPath();

            IERC20(tokenIn).approve(address(ROUTER), maxIn);
            amountIn = ROUTER.exactOutput(
                IV3SwapRouter.ExactOutputParams({
                    path: path,
                    recipient: payment.payTo,
                    amountOut: payment.amountOut,
                    amountInMaximum: maxIn
                })
            );
            IERC20(tokenIn).approve(address(ROUTER), 0);
        }

        if (maxIn > amountIn) _transfer(tokenIn, payer, maxIn - amountIn);

        emit Settled(payer, payment.payTo, tokenIn, amountIn, payment.tokenOut, payment.amountOut, payment.resource);
    }

    function hashPayment(Payment calldata p) public pure returns (bytes32) {
        return keccak256(abi.encode(PAYMENT_TYPEHASH, p.payTo, p.tokenOut, p.amountOut, p.resource));
    }

    function _transfer(address token, address to, uint256 amount) private {
        (bool ok, bytes memory data) = token.call(abi.encodeCall(IERC20.transfer, (to, amount)));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
